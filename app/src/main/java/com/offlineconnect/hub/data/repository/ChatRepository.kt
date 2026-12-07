package com.offlineconnect.hub.data.repository

import com.offlineconnect.hub.data.local.AppDatabase
import com.offlineconnect.hub.data.local.DirectMessageEntity
import com.offlineconnect.hub.data.local.GroupEntity
import com.offlineconnect.hub.data.local.GroupMessageEntity
import com.offlineconnect.hub.data.local.KnownPeerEntity
import com.offlineconnect.hub.data.local.OutboxEntity
import com.offlineconnect.hub.model.DirectMessage
import com.offlineconnect.hub.model.GroupMessage
import com.offlineconnect.hub.model.GroupRoom
import com.offlineconnect.hub.model.OutboxRecord
import com.offlineconnect.hub.model.Peer
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

class ChatRepository(private val db: AppDatabase) {
    companion object {
        const val MESSAGE_TTL_MS = 24L * 60L * 60L * 1000L

        fun makeDirectThreadId(idA: String, idB: String): String =
            if (idA < idB) "dm:$idA:$idB" else "dm:$idB:$idA"
    }

    private val json = Json { ignoreUnknownKeys = true; encodeDefaults = true }

    val directMessagesFlow: Flow<Map<String, List<DirectMessage>>> =
        db.directMessageDao().observeAll().map { entities ->
            val cutoff = System.currentTimeMillis() - MESSAGE_TTL_MS
            val grouped = linkedMapOf<String, MutableList<DirectMessage>>()
            for (entity in entities) {
                if (entity.createdAt <= cutoff) continue
                val msg = runCatching { json.decodeFromString<DirectMessage>(entity.jsonPayload) }.getOrNull() ?: continue
                grouped.getOrPut(msg.threadId) { mutableListOf() }.add(msg)
            }
            grouped
        }

    val groupsFlow: Flow<List<GroupRoom>> =
        db.groupDao().observeAll().map { entities ->
            entities.mapNotNull { runCatching { json.decodeFromString<GroupRoom>(it.jsonPayload) }.getOrNull() }
        }

    val groupMessagesFlow: Flow<Map<String, List<GroupMessage>>> =
        db.groupMessageDao().observeAll().map { entities ->
            val cutoff = System.currentTimeMillis() - MESSAGE_TTL_MS
            val grouped = linkedMapOf<String, MutableList<GroupMessage>>()
            for (entity in entities) {
                if (entity.createdAt <= cutoff) continue
                val msg = runCatching { json.decodeFromString<GroupMessage>(entity.jsonPayload) }.getOrNull() ?: continue
                grouped.getOrPut(msg.groupId) { mutableListOf() }.add(msg)
            }
            grouped
        }

    suspend fun purgeExpired(nowMs: Long = System.currentTimeMillis()) {
        val cutoff = nowMs - MESSAGE_TTL_MS
        db.directMessageDao().deleteOlderThan(cutoff)
        db.groupMessageDao().deleteOlderThan(cutoff)
        db.outboxDao().deleteOlderThan(cutoff)
    }

    suspend fun saveDirectMessage(msg: DirectMessage) {
        val sanitized = msg.copy(
            fileTransfer = msg.fileTransfer?.copy(downloadUrl = msg.fileTransfer.downloadUrl),
            voiceNote = msg.voiceNote
        )
        db.directMessageDao().upsert(
            DirectMessageEntity(
                id = sanitized.id,
                threadId = sanitized.threadId,
                senderId = sanitized.senderId,
                createdAt = sanitized.createdAt,
                jsonPayload = json.encodeToString(sanitized)
            )
        )
    }

    suspend fun saveDirectMessagesBulk(messages: List<DirectMessage>) {
        if (messages.isEmpty()) return
        val entities = messages.map { msg ->
            DirectMessageEntity(
                id = msg.id,
                threadId = msg.threadId,
                senderId = msg.senderId,
                createdAt = msg.createdAt,
                jsonPayload = json.encodeToString(msg)
            )
        }
        db.directMessageDao().upsertAll(entities)
    }

    suspend fun loadDirectMessagesMap(): Map<String, List<DirectMessage>> {
        purgeExpired()
        val cutoff = System.currentTimeMillis() - MESSAGE_TTL_MS
        val grouped = linkedMapOf<String, MutableList<DirectMessage>>()
        for (entity in db.directMessageDao().getAll()) {
            if (entity.createdAt <= cutoff) continue
            val msg = runCatching { json.decodeFromString<DirectMessage>(entity.jsonPayload) }.getOrNull() ?: continue
            grouped.getOrPut(msg.threadId) { mutableListOf() }.add(msg)
        }
        return grouped
    }

    suspend fun deleteDirectMessage(messageId: String) = db.directMessageDao().deleteById(messageId)

    suspend fun deleteDirectThread(threadId: String) = db.directMessageDao().deleteThread(threadId)

    suspend fun saveGroup(group: GroupRoom) {
        db.groupDao().upsert(
            GroupEntity(
                id = group.id,
                createdAt = group.createdAt,
                pinned = group.pinned,
                jsonPayload = json.encodeToString(group)
            )
        )
    }

    suspend fun saveGroupsBulk(groups: List<GroupRoom>) {
        if (groups.isEmpty()) return
        db.groupDao().upsertAll(groups.map { g ->
            GroupEntity(g.id, g.createdAt, g.pinned, json.encodeToString(g))
        })
    }

    suspend fun loadGroups(): List<GroupRoom> =
        db.groupDao().getAll().mapNotNull { runCatching { json.decodeFromString<GroupRoom>(it.jsonPayload) }.getOrNull() }

    suspend fun deleteGroup(groupId: String) {
        db.groupDao().deleteById(groupId)
        db.groupMessageDao().deleteByGroupId(groupId)
    }

    suspend fun saveGroupMessage(msg: GroupMessage) {
        db.groupMessageDao().upsert(
            GroupMessageEntity(
                id = msg.id,
                groupId = msg.groupId,
                createdAt = msg.createdAt,
                jsonPayload = json.encodeToString(msg)
            )
        )
    }

    suspend fun saveGroupMessagesBulk(messages: List<GroupMessage>) {
        if (messages.isEmpty()) return
        db.groupMessageDao().upsertAll(messages.map { m ->
            GroupMessageEntity(m.id, m.groupId, m.createdAt, json.encodeToString(m))
        })
    }

    suspend fun loadGroupMessagesMap(): Map<String, List<GroupMessage>> {
        purgeExpired()
        val cutoff = System.currentTimeMillis() - MESSAGE_TTL_MS
        val grouped = linkedMapOf<String, MutableList<GroupMessage>>()
        for (entity in db.groupMessageDao().getAll()) {
            if (entity.createdAt <= cutoff) continue
            val msg = runCatching { json.decodeFromString<GroupMessage>(entity.jsonPayload) }.getOrNull() ?: continue
            grouped.getOrPut(msg.groupId) { mutableListOf() }.add(msg)
        }
        return grouped
    }

    suspend fun deleteGroupMessage(messageId: String) = db.groupMessageDao().deleteById(messageId)

    suspend fun saveKnownPeers(peers: List<Peer>) {
        if (peers.isEmpty()) return
        db.knownPeerDao().upsertAll(peers.map { p ->
            KnownPeerEntity(p.id, p.name, json.encodeToString(p))
        })
    }

    suspend fun loadKnownPeers(): List<Peer> =
        db.knownPeerDao().getAll().mapNotNull { runCatching { json.decodeFromString<Peer>(it.jsonPayload) }.getOrNull() }

    suspend fun deleteKnownPeer(peerId: String) = db.knownPeerDao().deleteById(peerId)

    suspend fun enqueueOutbox(item: OutboxRecord) {
        db.outboxDao().upsert(
            OutboxEntity(item.id, item.kind, item.targetId, item.payloadJson, item.attempts, item.createdAt)
        )
    }

    suspend fun loadOutbox(): List<OutboxRecord> {
        purgeExpired()
        return db.outboxDao().getAll().map {
            OutboxRecord(it.id, it.kind, it.targetId, it.payloadJson, it.attempts, it.createdAt)
        }
    }

    suspend fun removeOutbox(id: String) = db.outboxDao().deleteById(id)

    suspend fun clearAllChatData() {
        db.directMessageDao().clearAll()
        db.groupMessageDao().clearAll()
        db.outboxDao().clearAll()
        db.groupDao().clearCustomGroups()
    }
}
