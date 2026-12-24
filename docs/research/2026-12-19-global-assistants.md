# Persistent assistants and proactive follow-ups

**Product idea · 2026-12-19 · Not part of the cross-workspace thread plan.** No background activity, access grant, timer or notification is enabled by this note.

## What the user wants to explore

A named assistant appears like a familiar thread in an Agents section. Its identity, avatar, instructions, memory, provider and model preferences, and configurable access survive starting a fresh conversation. The user can talk to it without choosing a project. It can do work directly across authorized locations or coordinate project threads when asked to delegate. A new conversation need not mean a new assistant.

An assistant could also notice unfinished conversations or useful developments across the user's chats and project activity. At a randomized interval, **perhaps 5–48 hours**, it could consider whether a follow-up would help. The interval is an idea to test, not a deadline or a quota for sending messages. If there's nothing useful, stay quiet.

## Examples worth testing

- **Seek closure:** “You were going to try the fix on Windows. Did it hold up, or should we reopen the issue?” Skip this if another thread already records the result.
- **Connect work across projects:** “The backend change you discussed yesterday affects a field the mobile app still uses. Would a comparison help?” Point to the relevant evidence and distinguish an inference from a verified failure.
- **Bring back useful research:** “You postponed that library upgrade because of a missing feature. The new release notes mention it. Here’s the source and what’s still unverified.” Only describe research actually performed.

## Questions for a future design session

- Which conversations and project activity may each assistant consult? How can the user inspect, exclude or forget sources? Reading activity is distinct from permission to publish it or send it to an external research service.
- Should timing be configurable per assistant? Consider quiet hours, pause, snooze, dismissal, duplicate suppression across assistants, and a cap on cost and interruptions. Avoid a burst of missed checks after sleep or reconnect.
- Should follow-ups appear in the original conversation, the assistant’s main chat, or a private inbox? Avoid exposing private context in a shared destination.
- What distinguishes a still-open question from a resolved or abandoned one? Test usefulness against real examples, not message volume.
- What research may run without a fresh prompt? A suggestion should not revive an expired task, edit files, start workers, or contact others on its own.

The first decision for any later prototype is whether a timely follow-up is more helpful than silence. Shared team channels and autonomous task execution are not prerequisites.
