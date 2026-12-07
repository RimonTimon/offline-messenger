package com.offlineconnect.hub.data.local

import android.content.Context
import android.content.SharedPreferences
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.PrimaryKey
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase
import com.offlineconnect.hub.model.UserProfile
import kotlinx.coroutines.flow.Flow
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import java.util.UUID
import kotlin.math.abs

@Entity(tableName = "direct_messages")
data class DirectMessageEntity(
    @PrimaryKey val id: String,
    val threadId: String,
    val senderId: String,
    val createdAt: Long,
    val jsonPayload: String
)

@Entity(tableName = "groups")
data class GroupEntity(
    @PrimaryKey val id: String,
    val createdAt: Long,
    val pinned: Boolean,
    val jsonPayload: String
)

@Entity(tableName = "group_messages")
data class GroupMessageEntity(
    @PrimaryKey val id: String,
    val groupId: String,
    val createdAt: Long,
    val jsonPayload: String
)

@Entity(tableName = "known_peers")
data class KnownPeerEntity(
    @PrimaryKey val id: String,
    val name: String,
    val jsonPayload: String
)

@Entity(tableName = "outbox")
data class OutboxEntity(
    @PrimaryKey val id: String,
    val kind: String,
    val targetId: String,
    val payloadJson: String,
    val attempts: Int,
    val createdAt: Long
)

@Dao
interface DirectMessageDao {
    @Query("SELECT * FROM direct_messages ORDER BY createdAt ASC")
    fun observeAll(): Flow<List<DirectMessageEntity>>

    @Query("SELECT * FROM direct_messages ORDER BY createdAt ASC")
    suspend fun getAll(): List<DirectMessageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: DirectMessageEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(entities: List<DirectMessageEntity>)

    @Query("DELETE FROM direct_messages WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM direct_messages WHERE threadId = :threadId")
    suspend fun deleteThread(threadId: String)

    @Query("DELETE FROM direct_messages WHERE createdAt <= :cutoff")
    suspend fun deleteOlderThan(cutoff: Long)

    @Query("DELETE FROM direct_messages")
    suspend fun clearAll()
}

@Dao
interface GroupDao {
    @Query("SELECT * FROM groups ORDER BY pinned DESC, createdAt ASC")
    fun observeAll(): Flow<List<GroupEntity>>

    @Query("SELECT * FROM groups ORDER BY pinned DESC, createdAt ASC")
    suspend fun getAll(): List<GroupEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: GroupEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(entities: List<GroupEntity>)

    @Query("DELETE FROM groups WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM groups WHERE id != 'group-broadcast'")
    suspend fun clearCustomGroups()
}

@Dao
interface GroupMessageDao {
    @Query("SELECT * FROM group_messages ORDER BY createdAt ASC")
    fun observeAll(): Flow<List<GroupMessageEntity>>

    @Query("SELECT * FROM group_messages ORDER BY createdAt ASC")
    suspend fun getAll(): List<GroupMessageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: GroupMessageEntity)

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(entities: List<GroupMessageEntity>)

    @Query("DELETE FROM group_messages WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM group_messages WHERE groupId = :groupId")
    suspend fun deleteByGroupId(groupId: String)

    @Query("DELETE FROM group_messages WHERE createdAt <= :cutoff")
    suspend fun deleteOlderThan(cutoff: Long)

    @Query("DELETE FROM group_messages")
    suspend fun clearAll()
}

@Dao
interface KnownPeerDao {
    @Query("SELECT * FROM known_peers ORDER BY name ASC")
    suspend fun getAll(): List<KnownPeerEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsertAll(entities: List<KnownPeerEntity>)

    @Query("DELETE FROM known_peers WHERE id = :id")
    suspend fun deleteById(id: String)
}

@Dao
interface OutboxDao {
    @Query("SELECT * FROM outbox ORDER BY createdAt ASC")
    suspend fun getAll(): List<OutboxEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(entity: OutboxEntity)

    @Query("DELETE FROM outbox WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM outbox WHERE createdAt <= :cutoff")
    suspend fun deleteOlderThan(cutoff: Long)

    @Query("DELETE FROM outbox")
    suspend fun clearAll()
}

@Database(
    entities = [
        DirectMessageEntity::class,
        GroupEntity::class,
        GroupMessageEntity::class,
        KnownPeerEntity::class,
        OutboxEntity::class
    ],
    version = 1,
    exportSchema = false
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun directMessageDao(): DirectMessageDao
    abstract fun groupDao(): GroupDao
    abstract fun groupMessageDao(): GroupMessageDao
    abstract fun knownPeerDao(): KnownPeerDao
    abstract fun outboxDao(): OutboxDao

    companion object {
        @Volatile
        private var INSTANCE: AppDatabase? = null

        fun getInstance(context: Context): AppDatabase {
            return INSTANCE ?: synchronized(this) {
                INSTANCE ?: Room.databaseBuilder(
                    context.applicationContext,
                    AppDatabase::class.java,
                    "offline_connect_hub.db"
                ).fallbackToDestructiveMigration(true)
                    .build()
                    .also { INSTANCE = it }
            }
        }
    }
}

class PreferencesStore(context: Context) {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("och_prefs_v1", Context.MODE_PRIVATE)
    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    companion object {
        val AVATAR_COLORS = listOf(
            "#2481CC", "#0D9488", "#4F46E5", "#D97706",
            "#059669", "#7C3AED", "#E11D48", "#0284C7"
        )
        private const val KEY_PROFILE = "user_profile"
        private const val KEY_DARK_MODE = "dark_mode"
        private const val KEY_MUTED_PEERS = "muted_peers"
        private const val KEY_LEFT_GROUPS = "left_groups"
        private const val KEY_PEER_NICKNAMES = "peer_nicknames"
        private const val KEY_LAST_SCANNED_HOST = "last_scanned_host"
        private const val KEY_DOWNLOAD_TREE_URI = "download_tree_uri"
        private const val KEY_DOWNLOAD_LABEL = "download_label"
    }

    fun loadUserProfile(): UserProfile {
        val raw = prefs.getString(KEY_PROFILE, null)
        if (!raw.isNullOrBlank()) {
            runCatching { json.decodeFromString<UserProfile>(raw) }.getOrNull()?.let { return it }
        }
        val deviceId = "dev-${UUID.randomUUID().toString().replace("-", "").take(12)}"
        val suffix = deviceId.takeLast(3).uppercase()
        val color = AVATAR_COLORS[abs(deviceId.hashCode()) % AVATAR_COLORS.size]
        val model = "${android.os.Build.MANUFACTURER} ${android.os.Build.MODEL}".trim().ifEmpty { "Android Phone" }
        val profile = UserProfile(
            deviceId = deviceId,
            nickname = "Mobile $suffix",
            avatarColor = color,
            avatarUrl = null,
            readReceiptsEnabled = true,
            deviceType = "mobile",
            deviceModel = model
        )
        saveUserProfile(profile)
        return profile
    }

    fun saveUserProfile(profile: UserProfile) {
        prefs.edit().putString(KEY_PROFILE, json.encodeToString(profile)).apply()
    }

    fun isDarkMode(): Boolean = prefs.getBoolean(KEY_DARK_MODE, false)

    fun setDarkMode(dark: Boolean) {
        prefs.edit().putBoolean(KEY_DARK_MODE, dark).apply()
    }

    fun loadMutedPeerIds(): Set<String> = prefs.getStringSet(KEY_MUTED_PEERS, emptySet())?.toSet() ?: emptySet()

    fun saveMutedPeerIds(ids: Set<String>) {
        prefs.edit().putStringSet(KEY_MUTED_PEERS, ids).apply()
    }

    fun loadLeftGroupIds(): Set<String> = prefs.getStringSet(KEY_LEFT_GROUPS, emptySet())?.toSet() ?: emptySet()

    fun saveLeftGroupIds(ids: Set<String>) {
        prefs.edit().putStringSet(KEY_LEFT_GROUPS, ids).apply()
    }

    fun loadPeerNicknames(): Map<String, String> {
        val raw = prefs.getString(KEY_PEER_NICKNAMES, null) ?: return emptyMap()
        return runCatching { json.decodeFromString<Map<String, String>>(raw) }.getOrDefault(emptyMap())
    }

    fun savePeerNicknames(map: Map<String, String>) {
        prefs.edit().putString(KEY_PEER_NICKNAMES, json.encodeToString(map)).apply()
    }

    fun loadLastScannedHostUrl(): String? = prefs.getString(KEY_LAST_SCANNED_HOST, null)?.takeIf { it.isNotBlank() }

    fun saveLastScannedHostUrl(url: String?) {
        if (url.isNullOrBlank()) prefs.edit().remove(KEY_LAST_SCANNED_HOST).apply()
        else prefs.edit().putString(KEY_LAST_SCANNED_HOST, url.trim()).apply()
    }

    fun getDownloadFolderLabel(): String = prefs.getString(KEY_DOWNLOAD_LABEL, "Downloads/Letter") ?: "Downloads/Letter"

    fun getDownloadTreeUri(): String? = prefs.getString(KEY_DOWNLOAD_TREE_URI, null)

    fun setDownloadFolder(uriString: String?, label: String) {
        prefs.edit()
            .putString(KEY_DOWNLOAD_TREE_URI, uriString)
            .putString(KEY_DOWNLOAD_LABEL, label)
            .apply()
    }
}
