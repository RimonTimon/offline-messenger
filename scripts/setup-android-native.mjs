import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const androidDir = path.join(rootDir, 'android');

if (!fs.existsSync(androidDir)) {
  console.error('android/ directory does not exist. Run "npx cap add android" first.');
  process.exit(1);
}

// 1. Copy native Java server & Capacitor plugin files into android/app/src/main/java/com/offlineconnect/hub/
const srcJavaDir = path.join(rootDir, 'android-native', 'java', 'com', 'offlineconnect', 'hub');
const destJavaDir = path.join(
  androidDir,
  'app',
  'src',
  'main',
  'java',
  'com',
  'offlineconnect',
  'hub'
);
fs.mkdirSync(destJavaDir, { recursive: true });

for (const file of fs.readdirSync(srcJavaDir)) {
  if (!file.endsWith('.java')) continue;
  fs.copyFileSync(path.join(srcJavaDir, file), path.join(destJavaDir, file));
  console.log(`Injected ${file} -> ${path.relative(rootDir, path.join(destJavaDir, file))}`);
}

// 2. Inject NanoHTTPD and Java-WebSocket dependencies into android/app/build.gradle
const appGradlePath = path.join(androidDir, 'app', 'build.gradle');
if (fs.existsSync(appGradlePath)) {
  let gradle = fs.readFileSync(appGradlePath, 'utf8');
  const requiredDeps = [
    "implementation 'org.nanohttpd:nanohttpd:2.3.1'",
    "implementation 'org.java-websocket:Java-WebSocket:1.5.6'",
  ];

  const missingDeps = requiredDeps.filter((dep) => !gradle.includes(dep));
  if (missingDeps.length > 0) {
    gradle = gradle.replace(
      /dependencies\s*\{/,
      `dependencies {\n    ${missingDeps.join('\n    ')}`
    );
    console.log('Injected Gradle dependencies:', missingDeps.join(', '));
  } else {
    console.log('Gradle dependencies already present.');
  }

  // Prevent duplicate META-INF resource collisions from embedded server dependencies
  if (!gradle.includes('META-INF/DEPENDENCIES')) {
    gradle = gradle.replace(
      /buildTypes\s*\{/,
      `packaging {\n        resources {\n            excludes += [\n                'META-INF/DEPENDENCIES',\n                'META-INF/LICENSE',\n                'META-INF/LICENSE.txt',\n                'META-INF/NOTICE',\n                'META-INF/NOTICE.txt',\n                'META-INF/INDEX.LIST'\n            ]\n        }\n    }\n    buildTypes {`
    );
    console.log('Injected Gradle packaging META-INF exclusions.');
  }

  fs.writeFileSync(appGradlePath, gradle, 'utf8');
}

// 2b. Ensure sufficient Gradle JVM heap for Android SDK 36 + dexing in CI
const gradlePropsPath = path.join(androidDir, 'gradle.properties');
if (fs.existsSync(gradlePropsPath)) {
  let props = fs.readFileSync(gradlePropsPath, 'utf8');
  if (props.includes('-Xmx1536m')) {
    props = props.replace('-Xmx1536m', '-Xmx2048m');
    fs.writeFileSync(gradlePropsPath, props, 'utf8');
    console.log('Increased Gradle JVM heap to -Xmx2048m.');
  }
}

// 3. Patch AndroidManifest.xml with required permissions, optional hardware features, and HostForegroundService
const manifestPath = path.join(androidDir, 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(manifestPath)) {
  let manifest = fs.readFileSync(manifestPath, 'utf8');

  const permissions = [
    'android.permission.INTERNET',
    'android.permission.ACCESS_NETWORK_STATE',
    'android.permission.CHANGE_NETWORK_STATE',
    'android.permission.ACCESS_WIFI_STATE',
    'android.permission.CHANGE_WIFI_MULTICAST_STATE',
    'android.permission.RECORD_AUDIO',
    'android.permission.CAMERA',
    'android.permission.MODIFY_AUDIO_SETTINGS',
    'android.permission.FOREGROUND_SERVICE',
    'android.permission.FOREGROUND_SERVICE_DATA_SYNC',
    'android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION',
    'android.permission.WAKE_LOCK',
    'android.permission.VIBRATE',
    'android.permission.POST_NOTIFICATIONS',
  ];

  const permLinesToAdd = permissions
    .filter((p) => !manifest.includes(`"${p}"`))
    .map((p) => `    <uses-permission android:name="${p}" />`);

  const optionalFeatures = [
    'android.hardware.camera',
    'android.hardware.microphone',
  ];
  const featureLinesToAdd = optionalFeatures
    .filter((f) => !manifest.includes(`"${f}"`))
    .map((f) => `    <uses-feature android:name="${f}" android:required="false" />`);

  const manifestAdditions = [...permLinesToAdd, ...featureLinesToAdd];
  if (manifestAdditions.length > 0) {
    manifest = manifest.replace(
      /<application\b/,
      `${manifestAdditions.join('\n')}\n\n    <application`
    );
  }

  if (!manifest.includes('android:usesCleartextTraffic="true"')) {
    manifest = manifest.replace(
      /<application\b/,
      '<application android:usesCleartextTraffic="true"'
    );
  }

  // Ensure smooth keyboard resizing (prevents Android emoji keyboard reload/reset on chat inputs)
  if (!manifest.includes('android:windowSoftInputMode=')) {
    manifest = manifest.replace(
      /<activity\b([^>]*android:name="[^"]*MainActivity"[^>]*)>/,
      '<activity$1 android:windowSoftInputMode="adjustResize">'
    );
  }

  if (!manifest.includes('HostForegroundService')) {
    const serviceDeclaration = `
        <service
            android:name=".HostForegroundService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="dataSync" />
    </application>`;
    manifest = manifest.replace('</application>', serviceDeclaration);
  }

  if (!manifest.includes('ScreenShareForegroundService')) {
    const screenShareServiceDeclaration = `
        <service
            android:name=".ScreenShareForegroundService"
            android:enabled="true"
            android:exported="false"
            android:foregroundServiceType="mediaProjection" />
    </application>`;
    manifest = manifest.replace('</application>', screenShareServiceDeclaration);
  }

  fs.writeFileSync(manifestPath, manifest, 'utf8');
  console.log('Patched AndroidManifest.xml with permissions, features, adjustResize, and native services.');
}

// 4. Inject matching letter Adaptive Vector App Icon (identical to AppLogo.tsx & /public/icon.svg)
const resDir = path.join(androidDir, 'app', 'src', 'main', 'res');
if (fs.existsSync(resDir)) {
  const drawableDir = path.join(resDir, 'drawable');
  const drawableV24Dir = path.join(resDir, 'drawable-v24');
  const mipmapAnyDpiDir = path.join(resDir, 'mipmap-anydpi-v26');
  const valuesDir = path.join(resDir, 'values');

  fs.mkdirSync(drawableDir, { recursive: true });
  fs.mkdirSync(drawableV24Dir, { recursive: true });
  fs.mkdirSync(mipmapAnyDpiDir, { recursive: true });

  const bgSolidXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path
        android:fillColor="#FFFFFFFF"
        android:pathData="M0,0h108v108h-108z" />
</vector>
`;

  const bgGradientXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <path android:pathData="M0,0h108v108h-108z">
        <aapt:attr name="android:fillColor">
            <gradient
                android:startX="54"
                android:startY="0"
                android:endX="54"
                android:endY="108"
                android:type="linear">
                <item android:color="#FFFFFFFF" android:offset="0.0" />
                <item android:color="#FFF4F8FC" android:offset="1.0" />
            </gradient>
        </aapt:attr>
    </path>
</vector>
`;

  const trianglePathData =
    'M8,10.7 C8,5.94 10.98,4.22 15.1,6.6 L38.14,19.9 C42.26,22.28 42.26,25.72 38.14,28.1 L15.1,41.4 C10.98,43.78 8,42.06 8,37.3 Z';
  const bubbleBodyPathData =
    'M15.2,17.2 L26.8,17.2 C28.24,17.2 29.4,18.36 29.4,19.8 L29.4,26.2 C29.4,27.64 28.24,28.8 26.8,28.8 L17.2,28.8 L12.6,32.6 L12.6,19.8 C12.6,18.36 13.76,17.2 15.2,17.2 Z';
  const dotsPathData =
    'M16.8,21.55 A1.45,1.45 0 1,0 16.8,24.45 A1.45,1.45 0 1,0 16.8,21.55 Z M21,21.55 A1.45,1.45 0 1,0 21,24.45 A1.45,1.45 0 1,0 21,21.55 Z M25.2,21.55 A1.45,1.45 0 1,0 25.2,24.45 A1.45,1.45 0 1,0 25.2,21.55 Z';

  // Exact AppLogo.tsx 48x48 brand logo paths scaled & centered in the 108dp adaptive icon safe zone
  const fgSolidXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:translateX="25.0"
        android:translateY="22.8"
        android:scaleX="1.30"
        android:scaleY="1.30">
        <path
            android:fillColor="#FF1399D3"
            android:pathData="${trianglePathData}" />
        <path
            android:fillColor="#FFFFFFFF"
            android:pathData="${bubbleBodyPathData}" />
        <path
            android:fillColor="#FF0D8AC9"
            android:pathData="${dotsPathData}" />
    </group>
</vector>
`;

  const fgGradientXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:translateX="25.0"
        android:translateY="22.8"
        android:scaleX="1.30"
        android:scaleY="1.30">
        <path android:pathData="${trianglePathData}">
            <aapt:attr name="android:fillColor">
                <gradient
                    android:startX="12"
                    android:startY="5"
                    android:endX="18"
                    android:endY="43"
                    android:type="linear">
                    <item android:color="#FF3BD3D3" android:offset="0.0" />
                    <item android:color="#FF1399D3" android:offset="0.5" />
                    <item android:color="#FF0267B8" android:offset="1.0" />
                </gradient>
            </aapt:attr>
        </path>
        <path
            android:fillColor="#FFFFFFFF"
            android:fillType="evenOdd"
            android:pathData="${bubbleBodyPathData} ${dotsPathData}" />
    </group>
</vector>
`;

  const monoXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp"
    android:height="108dp"
    android:viewportWidth="108"
    android:viewportHeight="108">
    <group
        android:translateX="25.0"
        android:translateY="22.8"
        android:scaleX="1.30"
        android:scaleY="1.30">
        <path
            android:fillColor="#FF000000"
            android:fillType="evenOdd"
            android:pathData="${trianglePathData} ${bubbleBodyPathData}" />
        <path
            android:fillColor="#FF000000"
            android:pathData="${dotsPathData}" />
    </group>
</vector>
`;

  const adaptiveIconXml = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/wichat_icon_bg" />
    <foreground android:drawable="@drawable/wichat_icon_fg" />
    <monochrome android:drawable="@drawable/wichat_icon_mono" />
</adaptive-icon>
`;

  fs.writeFileSync(path.join(drawableDir, 'wichat_icon_bg.xml'), bgSolidXml, 'utf8');
  fs.writeFileSync(path.join(drawableV24Dir, 'wichat_icon_bg.xml'), bgGradientXml, 'utf8');
  fs.writeFileSync(path.join(drawableDir, 'wichat_icon_fg.xml'), fgSolidXml, 'utf8');
  fs.writeFileSync(path.join(drawableV24Dir, 'wichat_icon_fg.xml'), fgGradientXml, 'utf8');
  fs.writeFileSync(path.join(drawableDir, 'wichat_icon_mono.xml'), monoXml, 'utf8');
  fs.writeFileSync(path.join(mipmapAnyDpiDir, 'ic_launcher.xml'), adaptiveIconXml, 'utf8');
  fs.writeFileSync(path.join(mipmapAnyDpiDir, 'ic_launcher_round.xml'), adaptiveIconXml, 'utf8');

  const bgColorXmlPath = path.join(valuesDir, 'ic_launcher_background.xml');
  if (fs.existsSync(bgColorXmlPath)) {
    fs.writeFileSync(
      bgColorXmlPath,
      `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">#FFFFFF</color>\n</resources>\n`,
      'utf8'
    );
  }

  console.log('Injected matching letter adaptive vector launcher icons.');

  // 5. Replace default Capacitor launch splash screen with letter system logo on matching #0B111A background
  for (const entry of fs.readdirSync(resDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('drawable')) continue;
    const oldSplashPng = path.join(resDir, entry.name, 'splash.png');
    if (fs.existsSync(oldSplashPng)) {
      fs.unlinkSync(oldSplashPng);
    }
  }

  // Exact letter logo centered inside 288dp Android 12+ splash safe zone (zero corner clipping)
  const splashLogoSolidXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="288dp"
    android:height="288dp"
    android:viewportWidth="288"
    android:viewportHeight="288">
    <group
        android:translateX="82.8"
        android:translateY="76.8"
        android:scaleX="2.80"
        android:scaleY="2.80">
        <path
            android:fillColor="#FF1399D3"
            android:pathData="${trianglePathData}" />
        <path
            android:fillColor="#FFFFFFFF"
            android:pathData="${bubbleBodyPathData}" />
        <path
            android:fillColor="#FF0D8AC9"
            android:pathData="${dotsPathData}" />
    </group>
</vector>
`;

  const splashLogoGradientXml = `<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    xmlns:aapt="http://schemas.android.com/aapt"
    android:width="288dp"
    android:height="288dp"
    android:viewportWidth="288"
    android:viewportHeight="288">
    <group
        android:translateX="82.8"
        android:translateY="76.8"
        android:scaleX="2.80"
        android:scaleY="2.80">
        <path android:pathData="${trianglePathData}">
            <aapt:attr name="android:fillColor">
                <gradient
                    android:startX="12"
                    android:startY="5"
                    android:endX="18"
                    android:endY="43"
                    android:type="linear">
                    <item android:color="#FF3BD3D3" android:offset="0.0" />
                    <item android:color="#FF1399D3" android:offset="0.5" />
                    <item android:color="#FF0267B8" android:offset="1.0" />
                </gradient>
            </aapt:attr>
        </path>
        <path
            android:fillColor="#FFFFFFFF"
            android:fillType="evenOdd"
            android:pathData="${bubbleBodyPathData} ${dotsPathData}" />
    </group>
</vector>
`;

  const splashLayerListXml = `<?xml version="1.0" encoding="utf-8"?>
<layer-list xmlns:android="http://schemas.android.com/apk/res/android">
    <item>
        <shape android:shape="rectangle">
            <solid android:color="#0E1117" />
        </shape>
    </item>
    <item
        android:width="180dp"
        android:height="180dp"
        android:gravity="center"
        android:drawable="@drawable/wichat_splash_logo" />
</layer-list>
`;

  fs.writeFileSync(path.join(drawableDir, 'wichat_splash_logo.xml'), splashLogoSolidXml, 'utf8');
  fs.writeFileSync(path.join(drawableV24Dir, 'wichat_splash_logo.xml'), splashLogoGradientXml, 'utf8');
  fs.writeFileSync(path.join(drawableDir, 'splash.xml'), splashLayerListXml, 'utf8');

  fs.mkdirSync(valuesDir, { recursive: true });
  const stylesXmlPath = path.join(valuesDir, 'styles.xml');
  const stylesXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.Light.DarkActionBar">
        <item name="colorPrimary">@color/colorPrimary</item>
        <item name="colorPrimaryDark">@color/colorPrimaryDark</item>
        <item name="colorAccent">@color/colorAccent</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:background">@null</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:background">@drawable/splash</item>
        <item name="windowSplashScreenBackground">#0E1117</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/wichat_splash_logo</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>
</resources>
`;
  fs.writeFileSync(stylesXmlPath, stylesXml, 'utf8');

  const colorsXmlPath = path.join(valuesDir, 'colors.xml');
  const colorsXml = `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="colorPrimary">#007AFF</color>
    <color name="colorPrimaryDark">#0E1117</color>
    <color name="colorAccent">#4DA3FF</color>
</resources>
`;
  fs.writeFileSync(colorsXmlPath, colorsXml, 'utf8');

  console.log('Replaced default Capacitor splash screen with letter vector splash.');
}

console.log('Native Android local server setup complete.');
