# Kyber — AI Chat & Smart Home Assistant

The **AI Chat** panel is the core of Kyber. It gives you a conversational interface for controlling your smart home, managing entities, editing automations, and building dashboards — all powered by your configured AI provider via Home Assistant's AI Task integration (e.g. Ollama, Home Assistant Cloud, OpenAI, Google).

---

## Table of Contents

1. [Opening the Panel](#opening-the-panel)
2. [Sending Messages](#sending-messages)
3. [Proposal / Plan Cards](#proposal--plan-cards)
4. [Autopilot Mode](#autopilot-mode)
5. [Conversation History & Context Compaction](#conversation-history--context-compaction)
6. [[CHANGE] Tagging](#change-tagging)
7. [Entity Autocomplete](#entity-autocomplete)
8. [Context Awareness](#context-awareness)
9. [Multi-language Support](#multi-language-support)
10. [Slash Commands](#slash-commands)

---

## Opening the Panel

Navigate to the **Kyber** entry in the Home Assistant sidebar. The panel opens in chat-only view. When the AI asks to edit an automation or dashboard, a CodeMirror YAML editor slides in on the right half of the screen.

![Kyber panel — initial state](images/01-initial-panel.png)

---

## Sending Messages

Type any question or instruction in the prompt box at the bottom and press **Ask** or `Enter`.

```
You: Turn on the living room lights at 80% brightness
```

```
You: Move all the bedroom sensors to the Bedroom area
```

```
You: Rename light.bedroom_ceiling to "Ceiling Light"
```

The AI understands **natural language** and **multiple languages**. If you refer to a room in Dutch ("Slaapkamer") or use a partial name ("the couch lamp"), the AI automatically maps it to the closest matching entity or area and notes the mapping in its reply.

![Prompt filled, ready to send](images/02-prompt-filled.png)

### Typing while Kyber answers

You can keep typing while an answer is running. A prompt sent meanwhile is **queued**: it appears dimmed above the prompt box, marked *waiting*. When the answer is done, all queued prompts go to the AI together as one turn, but they show up as separate bubbles in the chat. Only one request runs at a time.

| Key / control | Effect |
|---|---|
| `↑` on an empty prompt box | Takes the queued prompts back into the box for editing |
| `×` on a queued prompt | Removes it from the queue |
| `Esc` (or **Cancel** in the thinking bubble) | Cancels the running answer; queued prompts move back into the box |

If the answer fails (error, timeout, rate limit), the queued prompts also move back into the box instead of being sent, and the error bubble offers **Retry** for the prompt that failed. Suggestion chips, clarify options and the YAML-error help send their text without touching what you are typing; during an answer they are queued like a typed prompt. Slash commands run at once, also during an answer.

### Prompt history

Press `↑` / `↓` in the prompt box to recall what you typed earlier, slash commands included, like a shell history. `↑` acts when the cursor is on the first line and `↓` when it is on the last, so multi-line text stays editable; going past the newest entry brings back your draft. While the entity autocomplete list is open, the arrow keys belong to the list.

The prompt history is stored per chat session in Home Assistant (last 100 prompts, a direct repeat kept once). It is separate from the conversation history the AI sees: compaction does not shorten it, and **Clear history** / `/reset` leaves it in place. Deleting a session deletes its prompt history.

After sending, the AI reply appears as an assistant bubble:

![AI text response](images/03-chat-ai-response.png)

### Entity chips

Entity IDs mentioned in AI responses are rendered as **live entity chips** — interactive inline badges showing the entity's current state:

```
The switch.espresso_machine [☕ Espresso Machine  off] is currently off.
```

- The chip shows the domain icon, friendly name, and live state value
- State classes are applied: `state-on` (amber), `state-off` (grey), `state-unavailable` (dimmed)
- Unknown entity IDs (hallucinations) show a red `?` badge
- Chips refresh automatically on every HA state update
- Hover the assistant bubble to reveal the **📋 copy** and **👍 👎 feedback** buttons

### How answers are formatted

Answers are Markdown: headings, bullet and numbered lists, **bold**, and
tables (`| a | b |` with a `|---|---|` line under the header; `---:` aligns a
column right, `:--:` centres it). Wide tables scroll sideways; entity IDs in a
cell become entity chips. A table the model wrote into a single line is split
into its rows.

A list item that is nothing but a short bold text (`- **Yes**`) is an option:
it becomes a button that sends that text as your next message. Bold anywhere
else (labels such as `**Total:**`, words in a sentence, table cells) stays
plain bold text.

### Area approval bar

When the AI detects entities with no area assigned, a compact approval bar appears **pinned at the top of the chat window**:

```
  Kitchen Light → assign to Kitchen?  ✓  ✗
```

Confirm or dismiss each suggestion without interrupting the chat flow.

---

## Proposal / Plan Cards

When you ask the AI to change entities, areas, labels, or call services, it responds with a structured **Proposal card** instead of making changes immediately.

### What a Proposal card shows

| Element | Description |
|---|---|
| **📋 Proposal** header | A one-line summary of what the AI intends to do |
| **What will change** list | One row per action: entity ID, change type badge, from → to |
| **Warnings** | Non-fatal side-effect notices (e.g. "area has entities assigned") |
| **Missing entity errors** | Red ⛔ banner if an entity ID wasn't found in HA; those actions are skipped |
| **✅ Execute** button | Applies all valid actions |
| **↩ Undo** button | Appears after execution; reverts every change |

![Plan card ready to execute](images/06-plan-card-ready.png)

The AI can also propose a plan directly in the chat flow:

![AI proposes plan from chat](images/17-full-flow-plan-from-chat.png)

### Checked automation proposals

A proposed automation or script is checked before its card appears: Home
Assistant's own validator, the real entities (options, attributes, attribute
values, including every value a schedule helper's blocks use), the fields of
every service call (an unknown field such as `target_temp` for
`climate.set_temperature` is reported with the valid ones) and three rules
(`climate.set_temperature` needs `hvac_mode` to switch a thermostat on; a
schedule trigger on an attribute misses the end of a block; a variable
compared with `states()` as is never matches a number). The AI gets up
to two rounds to fix what the check finds. Whatever is still wrong appears
in a yellow ⚠ box on the card, so you can see it before you apply the
proposal. Outdated but still accepted syntax (`data_template`, `service:`)
is fixed when the AI corrects anyway, and never shown.

### After execution

On success, a green result row appears and the **↩ Undo** button becomes available:

![Plan executed successfully with undo button](images/07-plan-execute-success.png)

On failure, a red error row shows the reason:

![Plan execution error](images/08-plan-execute-error.png)

### Missing entity handling

If the AI includes an entity ID that does not exist in your Home Assistant:

- A red ⛔ banner lists the unknown IDs.
- Those rows are dimmed and **skipped** when you click Execute.
- The Execute button label shows the count: `✅ Execute (2 of 3)`.

![Plan card with missing entity warning](images/09-plan-missing-entity.png)

### Example interaction

```
You: Set the thermostat to 21°C and turn off the garden switch
```

The AI returns:

```
I'll update both devices for you.
```

Followed by a Proposal card:

```
📋 Proposal
  Adjust thermostat and garden switch

What will change
  climate.living_room   [climate.set_temperature]   19°C → 21°C
  switch.garden         [switch.turn_off]            on → off

                    ✅ Execute
```

After clicking **Execute**:

```
✅ Done — 2 action(s) applied.
↩ Undo (2 actions)
```

### Supported action types

| Badge | What it does |
|---|---|
| `Area` | Assign an entity to an area |
| `Name` | Rename an entity |
| `Label` | Add a label to an entity |
| `Remove label` | Remove a label from an entity |
| `Create area` | Create a new HA area |
| `Rename area` | Rename an existing area |
| `Delete area` | Delete an area |
| `<domain>.<service>` | Call any HA service (e.g. `light.turn_on`, `climate.set_temperature`) |

---

## Autopilot Mode

Autopilot lets Kyber execute proposals and apply YAML suggestions automatically, without you clicking **Execute** or **Apply** each time.

### Enabling / disabling

Type a slash command in the prompt box:

```
/autopilot on
```

```
/autopilot off
```

An **⚡ AUTOPILOT ON** badge pulses orange in the header whenever autopilot is active.

![Autopilot badge active](images/13-autopilot-badge-active.png)

### Behaviour in autopilot mode

| Event | Normal mode | Autopilot mode |
|---|---|---|
| Proposal card rendered | Shows **Execute** button | Auto-executes after **2 seconds** |
| YAML suggestion rendered | Shows **Apply** button | Auto-applies immediately (if editor is open) |
| Dashboard / editor open prompt | Shows **Open editor** button | Clicks button automatically after 300 ms |

> **Caution:** Autopilot makes real changes to your Home Assistant setup without confirmation. Use it only when you trust the AI's proposals for the current task.

---

## Conversation History & Context Compaction

Every message you send and every AI reply is kept in a rolling **chat history** that is forwarded to the AI with each new request. This allows multi-turn conversations where the AI remembers what was said earlier.

Kyber now persists this chat history (including the compacted summary) in Home Assistant storage, scoped to the currently logged-in user. This means chat context survives browser refreshes and Home Assistant restarts.

### Clear history

Use the **Clear history** button in the chat toolbar to reset the current user's conversation state. This clears:

- the visible chat messages in the panel
- in-memory `_chatHistory`
- persisted history and compacted summary in HA storage for that user

An answer still running is dropped, and prompts waiting in the queue move back into the prompt box. The same happens on `/session new`, `/session switch` and `/session delete`, so a late answer or a summary never lands in another conversation.

### History window

Every message that has not been compacted yet goes to the AI with each request; there is no fixed window of the last N messages. Compaction keeps that part small, and the prompt budget (below) drops the oldest messages first when the model's window is too small.

| Parameter | Default |
|---|---|
| Compaction trigger | more than **20** messages or more than **12,000** characters |
| Compacted per run | the oldest half (count trigger) or the oldest ~**6,000** characters (size trigger), whole messages only |
| Summary length | at most **2,000** characters, the same in the panel and in storage |
| Change records kept | the newest **20** |
| Messages stored per session | **50** (only reached when compaction keeps failing) |

### Compaction (summarisation)

When the history grows beyond the trigger, the oldest messages are summarised server-side via `/api/kyber/summarize`. The summary is sent with later requests under `[Earlier in this conversation]`. The summariser is told the 2,000-character limit; a longer answer loses its oldest part, never its newest.

`[CHANGE]` records (see below) are **not** summarised: when they leave the history they move word for word into a separate list of the session, sent under `[Changes made earlier in this conversation]`. The AI therefore always knows what was actually done, without relying on the summariser to copy it.

If the summariser fails, nothing is compacted: the messages stay in the history and the next answer tries again.

### What the AI sees per request

The prompt starts with the parts that stay the same from one request to the next, so providers can reuse them (prompt caching), and ends with what changes:

```
<system prompt: rules, home structure (areas, labels, zones, counts), user, dashboards>

[Earlier in this conversation]
<compacted summary>

[Changes made earlier in this conversation]
[CHANGE] The following changes were successfully applied: …

[Recent messages]
User: Turn on the bedroom light
Assistant: Done — bedroom light is now on.
…

<recalled memory facts>
<live home state (person locations, notable states), editor YAML, response mode>
User: <your current message>
Assistant:
```

The system prompt also contains a short "query type → first tool" router, so current-state questions prefer `get_entity_state`, room questions prefer `get_area_entities`, and room-management tools such as `get_areas` are only used for area-specific requests.

### Questions about the past

Two tools read Home Assistant's recorder, so questions like "what was the average indoor temperature last month, and how cold was the coldest day?" are answered from recorded data instead of estimated:

- **`get_statistics`** aggregates one or more entities over a period (`start` like `30d` or an ISO date) per hour, day or week. An optional time-of-day `window` such as `18:00-08:00` may cross midnight; it is counted for the day it starts. With `distribution: true` the answer adds mean, median, P10, P90, min and max over the buckets. Meters (`state_class` `total`/`total_increasing`) are summed as the change per bucket, other numbers give mean/min/max, and entities with text states (on/off, an input_select) give the hours spent in each state. Long-term statistics are used when they exist, otherwise the state history.
- **`get_history`** returns the recorded state changes themselves, newest kept, for questions like "when did the door last open". It reads only the newest changes from the database, so a meter reporting every few seconds stays fast.

The recorder keeps state changes only for its `purge_keep_days` (10 by default), but hourly statistics indefinitely. When a period starts before that horizon, both tools say so, so that an empty history is not taken for an outage; older periods are answered with `get_statistics`.

Windows are counted in whole hours because long-term statistics are hourly; `18:30-07:45` becomes `19:00-07:00`, and the answer says so. Buckets that are cut off by the period (the night still running) or lack data are marked and left out of the distribution. Both answers are capped below the tool-result limit: older rows are dropped first, summaries stay. Without the recorder integration both tools return a clear error.

With a cloud provider (OpenAI, Azure, Anthropic) the same parts go as real roles: the system prompt as system message (Anthropic: marked for prompt caching), the conversation as separate user/assistant messages, and the per-request part together with your message as the last user message. The history is sent exactly once. With a Home Assistant AI task entity Kyber sends the text above, and Home Assistant builds the roles.

Whether a local server reuses the unchanged start depends on the server and the model: a server that can resume from any shared prefix (plain llama.cpp with an attention-only model) benefits; some servers only reuse a cache when the prompt matches up to its end.

### Fitting the prompt into the context window

The prompt may fill **75 %** of the chat model's context window (4 characters per token); the rest is left for the answer. The window is the **Chat Model: Context Window** setting, or the provider's window when a cloud provider handles chat. Recalled memory facts always get their own slice (10 % of the limit, at least 2,000 characters), most relevant first.

When the prompt is still too long, Kyber leaves out parts in this order and reports it in the thinking lines:

1. the oldest messages of the conversation history,
2. the compacted summary,
3. change records, oldest first,
4. older tool rounds of the current turn,
5. recalled memory facts,
6. as a last resort, the middle of the system prompt, then of the per-request part.

Your current message, the `Assistant:` marker and the newest tool results are never cut.

---

## [CHANGE] Tagging

Every time a proposal is successfully executed, or a YAML file is saved, Kyber writes a special tagged entry into the conversation history:

```
[CHANGE] The following changes were successfully applied:
- call_service on light.bedroom: off → on (brightness 200)
- assign_area on sensor.bedroom_temp: Kitchen → Bedroom
```

```
[CHANGE] automation YAML saved: morning_lights
```

```
[CHANGE] Dashboard "My Dashboard" saved successfully.
```

These `[CHANGE]` lines are **never summarised away**: compaction moves them word for word into the session's change list (the newest 20 are kept), and the prompt budget drops them only after the history and the summary. They give the AI a reliable, persistent record of the changes made in the session, so follow-up questions like *"what did you just change?"* or *"undo the last thing"* have accurate context, also after a page reload.

After a reload, a `[CHANGE]` message that is still in the history shows its **Undo** button again with the current state of the action (applied, undone), and executed plan cards keep their done state.

---

## Entity Autocomplete

The prompt box includes a live autocomplete dropdown that helps you reference exact entity IDs without having to remember them.

### Triggering autocomplete

| Trigger | What it matches |
|---|---|
| Type any partial text (≥ 2 chars) | All `entity_id` values that **start with** your text |
| Type `/` | Available slash commands |
| Type `/automation open <partial>` | Automation names / entity IDs |
| Type `/script open <partial>` | Script names / entity IDs |
| Type `/dashboard open <partial>` | Dashboard url_paths / titles |

### Navigating the dropdown

| Key | Action |
|---|---|
| `↓` / `↑` | Move selection |
| `Enter` or `Tab` | Insert highlighted item |
| `Escape` | Close without inserting |

The dropdown shows both the `entity_id` (monospace) and the friendly name beneath it.

### Example

```
You type: light.bed[↓ dropdown opens]
   light.bedroom
   light.bedroom_ceiling   "Ceiling Light"
   light.bedroom_lamp      "Bedside Lamp"
```

Press `Enter` or `Tab` to insert the full entity ID at the cursor.

---

## Context Awareness

Every AI request is sent with a compact context block built from your live Home Assistant state. The AI therefore knows:

| Context | Detail |
|---|---|
| **Home summary** | Counts for areas, labels, automations, scripts, and entity domains |
| **Areas** | Name and `area_id` for every area |
| **Current home state** | Only notable per-area state (lights on, occupancy, temperature, media, alerts) |
| **Dashboards** | Title, `url_path`, and mode for every Lovelace panel |
| **Custom card resources** | JS resource URLs loaded via HACS or manually |
| **Current user** | Your display name and admin/standard role |
| **Open editor content** | Full YAML of the automation or dashboard currently in the editor |

This means you can ask things like:

```
You: Which lights are in the Kitchen area?
You: Add a tile card for every sensor in the Bedroom to my Test dashboard
You: What automations do I have that use the motion sensor?
```

Kyber also injects a short "query type → first tool" router near the top of the prompt so current-state questions prefer `get_entity_state`, room questions prefer `get_area_entities`, and room-management tools such as `get_areas` are only used for area-specific requests.

…and the AI can answer accurately without you copy-pasting entity IDs.

### Custom card awareness

If you have custom Lovelace cards installed (e.g. via HACS), their JS resource URLs are fetched once per session and included in context. The AI will use `type: custom:<card-name>` syntax automatically when those cards are available.

---

## Knowledge / Memory

Kyber maintains a **knowledge store** — a set of learned facts about your home that are recalled during AI requests. When a fact is used, the memory badge pulses to indicate knowledge was applied.

![Memory badge pulsing after knowledge recall](images/04-memory-recall-pulse.png)

Click the memory badge to open the popover and see which facts were recalled in the last turn:

![Memory popover showing recalled facts](images/05-memory-popover-recalled.png)

Use `/memory analyze` or `/memory deep` to build up the knowledge store from your existing automations, dashboards, and entity registry.

---

## Multi-language Support

Kyber works in English, Dutch, German, French, Spanish, and Italian — no configuration needed.

Write your message in whatever language feels natural. The AI always replies in the same language you used.

```
You: Zet de woonkamer lampen aan op 60%
You: Schalte das Licht im Schlafzimmer aus
You: Allume les lumières du salon
```

### How it works

Kyber's knowledge store is indexed in English (entity notes, memory facts, area mappings). When you write in a non-English language, your query is silently translated to English before the knowledge lookup so the right facts surface — then the AI replies in your language.

This is fully automatic. The system detects whether non-English messages have been sent recently (last 10 prompts) and enables translation only when needed. Once all recent messages are English again, it switches back. You will never see any indication of this happening.

### Supported languages

| Language | Rooms | Devices | Actions | Appliances |
|---|---|---|---|---|
| Dutch (nl) | ✓ | ✓ | ✓ | ✓ |
| German (de) | ✓ | ✓ | ✓ | ✓ |
| French (fr) | ✓ | ✓ | ✓ | ✓ |
| Spanish (es) | ✓ | ✓ | ✓ | ✓ |
| Italian (it) | ✓ | ✓ | ✓ | ✓ |

Entity IDs and proper names are always passed through unchanged — they are language-neutral by design.

---

## Slash Commands

Slash commands are typed directly in the prompt box and execute without going to the AI.

### Autopilot

```
/autopilot on        — enable autopilot mode
/autopilot off       — disable autopilot mode
```

### Automation

```
/automation open <name>     — open automation YAML editor (partial name OK)
/automation close           — close the editor
/automation save            — save the current automation
/automation new             — open HA automation editor in a new tab
/automation delete <name>   — permanently delete an automation
```

### Script

```
/script open <name>         — open script YAML editor
/script close               — close the editor
/script save                — save the current script
/script new                 — open HA script editor in a new tab
/script delete <name>       — permanently delete a script
```

### Dashboard

```
/dashboard open [name]      — open dashboard YAML editor
/dashboard close            — close the editor
/dashboard save             — save the current dashboard
/dashboard new              — create a new dashboard (prompts for title)
/dashboard delete           — delete the currently open dashboard
```

### Area

```
/area new <name>                    — create a new area
/area delete <name>                 — delete an area
/area rename <old> to <new>         — rename an area
/area list                          — list all areas
```

### Blueprint

```
/blueprint browse           — open HA blueprint page in a new tab
```

### Session

```
/session list              — list chat sessions
/session new [name]        — create and switch to a new session
/session switch <name>     — switch active session
/session delete            — delete current session (with confirmation)
```

### Knowledge / Memory

```
/memory                    — list memory entries  (/knowledge is an alias)
/memory search <q>         — search entries by keyword, category, or tag
/memory add <text>         — add a new fact directly
/memory analyze            — propose facts from your current setup
/memory deep               — start deep background analysis (6-lens rotation)
/memory stats              — show entry counts by category and source
/memory delete <id>        — delete a memory entry (autocomplete on IDs)
```

### Update

```
/update                    — check for updates via HACS and install
/update restart            — install via HACS + restart HA
/update force              — bypass HACS, download direct from GitHub
/update force restart      — download direct from GitHub + restart HA
```

### Utility

```
/help [topic]              — show command help
/reset                     — clear current session history (with confirmation)
```

All slash commands that make changes show a **confirmation card** with an Execute and Cancel button before taking effect. Destructive operations (delete) display an additional danger warning.

![Command card — safe action](images/10-command-card-safe.png)

![Command card — dangerous action with red styling](images/11-command-card-danger.png)

---

## Area Suggestion Cards

Kyber watches for entities that have no area assigned. When it detects one, it proactively shows a suggestion card in the chat:

```
🏠 onoff_keuken_espresso_307 has no area — assign to Keuken?

[ ✓ Assign ]   [ ✕ Dismiss ]
```

Clicking **Assign** calls the execute endpoint to set the area. Clicking **Dismiss** records the dismissal so the same suggestion isn't shown again.

### Location intent detection

If you type a statement like:

```
De espresso machine staat in de keuken
The coffee maker is in the kitchen
```

Kyber classifies this as an **action intent** (not a question) and triggers the area assignment flow automatically — no need to use a slash command.

**Supported location phrases:**
- Dutch: *staat in, zit in, hangt in, ligt in, hoort in, staan in*
- English: *is in the, belongs in, located in, placed in*

---

## Sample Conversations

### Controlling devices

```
You: Turn on all the lights in the living room at 50%

AI: I'll turn on the living room lights at 50% brightness.

📋 Proposal
  Turn on all living room lights at 50% brightness

What will change
  light.living_room_main   [light.turn_on]   off → on (brightness 127)
  light.living_room_lamp   [light.turn_on]   off → on (brightness 127)

✅ Execute
```

### Reorganising areas

```
You: All my bedroom devices are in the wrong area — move sensor.bedroom_temp,
     switch.bedroom_fan, and light.bedroom to "Bedroom"

AI: I'll move all three to the Bedroom area.

📋 Proposal
  Assign three bedroom devices to Bedroom

What will change
  sensor.bedroom_temp   [Area]   Kitchen → Bedroom
  switch.bedroom_fan    [Area]   (none)  → Bedroom
  light.bedroom         [Area]   Hallway → Bedroom

✅ Execute
```

### Multi-turn editing

```
You: Open the morning lights automation

AI: [opens editor with YAML]
    Here's the Morning Lights automation. What would you like to change?

You: Make it trigger at 7:30 instead of 7:00

AI: [returns updated YAML block with Apply button]
    I've updated the trigger time from 07:00 to 07:30.

You: Also add a condition so it only runs on weekdays

AI: [returns another updated YAML block]
    Done — I've added a weekday condition.
```
