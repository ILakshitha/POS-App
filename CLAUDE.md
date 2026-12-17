# CLAUDE.md

Instructions for Claude Code working on this project. Read this every session.
For full context see `overview.md`; for the build checklist see `plan.md`.

## What this project is

An AI-powered Telegram community simulation for a **trading** group. Multiple
bots hold conversations inside one Telegram group. A central Python backend
controls every bot. Bots only talk in the group — never in private chats.

## Golden rules

1. **One phase at a time.** Work only on the current phase from `plan.md`.
   Do not jump ahead or build future phases unprompted. End each phase in a
   runnable, working state.
2. **Bots are thin adapters.** A bot file contains only Telegram glue. All
   decisions — who talks, when, what they say — live in `services/`. Never put
   conversation logic inside a bot file.
3. **Shared backend, two Applications.** `python-telegram-bot` runs each bot in
   its own `Application` with its own polling loop. Run both `Application`
   objects together under one shared async runner (`runner.py`). They share a
   single engine, scheduler, and DB. Do NOT try to drive both bots from one
   synchronous `main.py` — it does not work with PTB's async model.
4. **Secrets stay in `.env`.** Never hardcode tokens or the group ID. Never
   print them in logs. `.env` is gitignored. Read config only via `config.py`.
5. **Commit after each working phase.** Keep commits small and phase-scoped.

## Tech stack — do not substitute without asking

- Python 3.11+
- `python-telegram-bot==22.7` (pinned — it is async; use `async`/`await`)
- `APScheduler` for scheduling
- `SQLite` via the stdlib `sqlite3` module
- `python-dotenv` for config
- Phase 6 AI: Anthropic API / OpenAI / Ollama (decided at Phase 6)

## Project structure

```
bots/          thin Telegram adapters (moderator_bot.py, community_bot.py)
services/      message_engine.py, scheduler_service.py, database.py
database/      trading.db (gitignored, created at runtime)
data/          seed_topics.py (starter trading topics + personalities)
config.py      loads + validates .env
runner.py      entry point — shared async runner for both bots
```

## Coding conventions

- Async throughout (PTB 22.x is async-only).
- Type hints on function signatures.
- The reply-generation function must keep a **stable signature** across phases
  so the Phase 6 AI swap changes nothing else.
- Database access goes through `database.py` — no raw SQL scattered in bots.
- Fail loudly on missing config; never silently default a token.
- Keep functions small and testable.

## Behaviour constraints (important)

- Community bots post **1 message every 2–5 minutes max**, with jitter. Never
  faster — Telegram will flag spam.
- Bots must ignore their own messages and must not reply to bot messages
  endlessly. Enforce cooldowns and a reply-depth limit (Phase 5).
- No spammy links, no repetitive text.

## Trading-content safety — non-negotiable

This is a community-simulation project, not a financial tool. Bot content must
stay **general discussion only**. Do NOT generate, and do NOT write code that
generates:

- Buy/sell signals, price targets, or anything framed as financial advice
- Fake trade results, fabricated P&L, or pump-and-dump style hype
- Promises or predictions of returns
- Impersonation of real, named traders or analysts

When you reach Phase 6, bake these limits into the AI system prompts. If a
requested feature would make the bots deceive real users about money, flag it
instead of building it.

## When unsure

Ask before: changing the stack, restructuring folders, adding dependencies, or
building beyond the current phase. A short question beats a wrong rebuild.
