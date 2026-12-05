# MetaAvatar Studio — Platform guide

How to use the platform, written for someone opening Studio for the first time. It describes what
works today. Sections marked *planned* show in Studio with the phase they belong to; the
[Roadmap](ROADMAP.md) tracks them.

For installing and starting the platform, see the [README](../README.md). In short: `make start`
(or `make docker` to run everything in containers), then open http://localhost:3100.

---

## 1. The idea in one minute

An **agent** is a character people talk to: it has a name, a personality, a voice, a body (the
**avatar**), and optionally documents it answers from. You build an agent in Studio, talk to it on
the **stage** while you edit, and **publish** it when it is right.

- The **draft** is your working copy. It saves by itself as you type.
- A **published version** is what visitors get. Publishing never happens by accident: you press
  Publish, and each time it creates a numbered version you can go back to.

The stage always shows an "AI" badge, and every agent follows the platform safety rules.

## 2. Finding your way around

| Menu | What it is for |
|---|---|
| **Home** | Where to begin: a walkthrough that ticks itself off as you go |
| **Agents** | Create, open, duplicate and delete agents |
| **Avatars** | The library of bodies. Preview each one and play its gestures |
| **Avatar Forge** | Make a talking avatar from one picture of a face (section 15) |
| **Voices** | Listen to the voices |
| **Knowledge** | Documents agents can answer from, and a console to try questions |
| **Playground** | Talk to any agent with performance readouts; test lip-sync |
| **Tools** | Add your tools and connectors; see every call agents made |
| **Embed and API** | Code for your website, your webhook, the signing secret, the API |
| **Conversations**, **Usage** | *Planned, phase 6* |
| **Memory** | Everything agents have saved about visitors, by agent and visitor, with Forget |
| **Safety** | The rules every agent follows, and what each audience setting adds |
| **Settings** | Your password, the people in the workspace, API keys, and the AI model settings |

**Getting around:** the arrows at the top go back and forward through the pages you visited, and
the trail beside them shows where you are (for example *Agents / Ava / Voice*); click any part of
it to go there. Inside an agent, **Previous** and **Next** at the foot of each panel walk through
the settings in order. The Playground and Avatars pages remember your last choices when you
refresh.

## 3. Create your first agent

1. **Agents → New agent.**
2. Choose a starting point: Blank, Tutor, Customer support, Meeting host or Game character.
3. Give it a name (optional; the template has one) and press **Create agent**.

You land in the agent editor. Settings are on the left, the stage is on the right.

## 4. The agent editor, panel by panel

Changes save on their own; the line under the agent's name says "Saving…" then "All changes
saved". Work through the panels in order the first time.

### Profile
- **Name**: what the agent calls itself.
- **Role**: one line on what it is for, such as "Maths tutor for ages 12 to 14". It shapes answers.
- **Greeting**: the first thing it says. Leave it empty to let the visitor speak first.
- **Language**: the language it starts in. It switches if the visitor speaks another one.

### Personality
- **Instructions**: who the agent is and how it should behave, in plain words. Short and specific
  works best: what it helps with, what it should not do, how long answers should be.
- **Four sliders**: warmth, formality, detail and humour. The label beside each slider says what
  the current position means.

### Voice
Press the play button to hear a sample, then **Use** to choose it. Filter by character (Warm,
Firm, Upbeat and so on) at the top. Some samples are not recorded yet; their play button is
greyed out, but the voice still works in conversation.

### Appearance
- **Avatar**: pick the body. Each model shows a small portrait (taken the first time it appears
  on a stage) and its file location; the selected one also shows its
  licence and where it came from. Add your own with *Add a VRM avatar*, or copy a `.vrm` file
  into `assets/avatars/` in the project folder. See the [avatar guide](../assets/avatars/README.md)
  for where to get models. Portraits made in the **Avatar Forge** are listed here too, marked
  *Portrait*; a portrait fills the stage whatever camera is chosen.
- **Camera**: Head and shoulders, Waist up, or Full body.
- **Body language**: play each gesture (wave, nod, shrug, explain, point, celebrate, think) and
  expression on the stage to check how the avatar moves. In a real conversation the agent chooses
  these itself from what it is saying.

### Knowledge
- **Documents**: tick the documents this agent may answer from. It looks things up, answers from
  what it finds, names the document, and says so when the answer isn't there. Documents are added
  under **Knowledge** in the main menu (section 6).
- **Web search**: lets the agent search Google for current facts. It uses its own share of the
  Gemini quota.

### Safety
Choose the **audience**: Adults, Teenagers or Children. Younger audiences get stricter rules on
top of the platform rules listed on the same page. The free Gemini tier is for adults only, so
don't put teen or children's agents in front of young people on it.

### Memory
Switch on **Remember returning visitors** and the agent saves short notes about the person it is
talking to (their name, what they are working on) and has them the next time the same visitor
comes back. It never saves passwords, payment or health details.

- **Memory** in the main menu lists every note, for all agents and visitors.
- **What it remembers about you** lists the notes saved while you talked to it in this browser.
  **Forget** removes one; **Forget everything** removes them all.
- Memory is always off for children's agents.
- A visitor is recognised by a random id kept in their browser, not by name. Clearing the
  browser's site data makes them a new visitor.

### Versions
A version is a numbered copy of the agent's settings that never changes once saved. One version
is **Live**: that is what visitors get.

- **Save the draft as a version** keeps the draft as it is now without changing what visitors
  get. Use it for work in progress or a variant to come back to.
- **Publish** (top of the page) saves a version and makes it live in one step.
- **View** shows a version's settings. Anything that differs from your draft is marked, with the
  draft's value beside it.
- **Edit** copies a version into the draft so you can change it. Save or publish the result as a
  new version; the old one stays as it was.
- **Make live** switches what visitors get to that version straight away, without touching the
  draft. This is the quickest way to roll back.
- **Discard draft changes** on the live version throws away everything since it was saved.

### Tools
What the agent can do besides talking.

- **Built-in actions.** *Show cards on screen* (a note, a few choices to pick from, or a link
  beside the avatar), *Ask for a person* (your webhook is told; without one the agent says honestly
  that it can't), and *End the conversation* (it says goodbye and hangs up when the visitor is done).
- **Your tools.** Tick the tools this agent may use. Tools are added on the **Tools** page (see
  section 13). A tool marked *Asks first* puts a question on the visitor's screen before every call.
- **Connectors.** Tick the MCP connectors this agent may use.
- **Camera and screen.** Lets visitors show the agent their camera or share their screen. Two
  buttons appear during a conversation; nothing is shown until the visitor presses one. Always off
  for children's agents.

### Embed
Put this agent on a website. Create an embed, optionally list the websites allowed to show it, and
paste the code into your page (see section 14). Visitors always get the published version.

## 5. Talk to your agent

On the stage press **Talk to (name)**. Allow the microphone when the browser asks.

- Speak normally. You can talk over the agent and it stops to listen.
- **Type a message** works too, and is the fallback if the microphone is blocked.
- **Mute** stops your microphone; **End** ends the conversation.
- Captions show what was said. When the agent answers from a document or the web, a **From** line
  under the captions names the source.
- If you change a setting during a conversation, a bar offers **Restart** so you hear the change.
- The avatar's **body language follows the conversation**: it waves on a greeting, looks
  thoughtful when you ask something that needs thought, nods, explains with its hands, and its
  face shows happy, sorry or surprised moments in what it says.
- **Click the avatar** at any time and it reacts with a random gesture.
- **Transcript** (under the stage once something has been said) shows the whole conversation and
  stays after you end it. **Copy** puts it on the clipboard.

In the editor you are always talking to the **draft**.

## 6. Give an agent documents

1. **Knowledge** (main menu) → add a file (PDF, Word, text, Markdown, HTML; up to 20 MB), a web
   page address, or paste text.
2. Wait for the status to turn **Ready**. "Word matching only" means the document works, but the
   agent finds passages by shared words rather than by meaning; press **Try again** later.
3. **Try a question** on the right shows which passages a question brings back. If the right
   passage isn't the best match, the document probably doesn't say it clearly enough.
4. Open the agent → **Knowledge** and tick the documents it should use.

Scanned PDFs (pictures of pages) contain no text and are refused with a message.

## 7. Publish

Press **Publish** at the top of the editor. A short checklist shows what is in place and what is
worth a look first (no instructions, a missing avatar file, documents not ready, or a draft you
haven't talked to since the last change), each with a link to fix it. Nothing on it stops you
publishing. Optionally describe what changed, and confirm. The
tag under the name changes to "Live v1" (then v2, v3…). After that:

- "Draft differs from live" appears whenever the draft has changes visitors don't have yet.
- Publish again to release them, or discard them under **Versions**.

## 8. The Playground

A test bench for any agent.

- **Agent** and **Version**: choose the agent, and whether to talk to the live version or the
  draft. They can look and sound different if the draft has unpublished changes.
- **Camera** and **Sound**: Speakers is the default; Headphones delays sound by a few
  milliseconds so lips and voice line up exactly.
- **Performance**: frame rate, lips-versus-sound offset, reply time, connection.
- **Body language**: the same gesture and expression buttons as in Appearance.
- **Lip-sync test**: the avatar mouths whatever your microphone hears. No AI is involved, so it
  works without a Gemini key.

## 9. Managing agents

On the **Agents** page, **More** on each row offers:

- **Duplicate**: a copy to experiment on.
- **Delete**: removes the agent and all its versions.

**Undo:** deleting an agent, a document, an avatar or a remembered note takes effect at once on
screen, and a bar at the bottom offers **Undo** for seven seconds. After that it is gone for good.

A search box appears once there are more than five agents.

## 10. When something goes wrong

| What you see | What it means | What to do |
|---|---|---|
| "Can't reach the API…" | The platform isn't running | `make start`, then `make status` |
| "The agent didn't join." | The agent worker isn't running | `make status`; `make restart s=worker` |
| "The AI service is out of quota right now." | The Gemini key's allowance is used up | Wait for it to refresh, or use another key in `.env` and `make restart` |
| "…out of quota for web search…" | The quota doesn't cover web search at the moment | Switch off *Search the web* in the agent's Knowledge tab |
| "The microphone is blocked for this page." | The browser refused the microphone | Allow it in the browser's site settings, or type instead |
| "You're signed out. Sign in to continue." | Your sign-in ended (14 days, or a password change) | Sign in again |
| "That email and password don't match an account." | A typo, or no such account | Check both; ask the owner to add you |
| "Too many tries in a short time." | Ten sign-in attempts in five minutes, or 30 conversations in a minute | Wait a few minutes |
| "This assistant isn't set up for this website." | The embed lists other websites | Add this site to the embed, or create a new embed |
| "The automatic check couldn't look at this picture…" | Gemini was out of quota, slow or unreachable | The owner reviews it under Avatar Forge; nothing is lost |
| "The marks don't look like a face yet." | A mark is in an impossible place | Read the message under the picture; it names the mark |
| "That picture is too small." | Shorter side under 256 pixels | Use a larger picture |
| A tool shows *Failed* in Activity | Your server answered with an error, too slowly, or not at all | Press **Try it** on the Tools page and read the message |
| The camera button does nothing | The browser refused the camera | Allow it in the browser's site settings |
| "This agent was changed somewhere else…" | Another tab or person saved a newer version | Press **Reload**; your last edit in this tab wasn't saved |
| "This avatar file couldn't be loaded…" | The model file was removed or is broken | Pick another avatar under Appearance, or put the file back |
| "No published version yet" | The Playground is set to the live version of an unpublished agent | Switch Version to Draft, or publish |
| A voice's play button is greyed out | Its sample isn't recorded yet | `make voices` records the missing ones |

Logs for each part are in `.run/` (`make logs`, or `make logs s=worker`).

## 11. Where things are kept

| What | Where |
|---|---|
| Accounts, agents, documents, memory, tools, the activity log, Forge consent records | The Postgres database (its files: `infra/docker/data/postgres/`) |
| Pictures in the Forge, until kept or thrown away | `data/forge/` (readable only by you) |
| Avatar models and kept portraits | `assets/avatars/` (each with an optional `.json` of name, source, licence; a portrait's also holds its marks) |
| Voice samples | `apps/studio/public/voices/` |
| Keys and settings | `.env` (never committed) |
| What was there before the database | `data/` (copied into the database on its first start, kept as a backup) |

Back up `infra/docker/data/postgres/` and `assets/avatars/` to keep your work. `make db` opens a
SQL prompt if you want to look. Put `DATABASE_URL=off` in `.env` to keep everything in files under
`data/` instead of a database.

## 12. Signing in, people and keys

- **First run.** The first person to open Studio creates the owner account.
- **Signing in.** Email and password. You stay signed in for 14 days on that browser. **Sign out**
  is at the foot of the menu.
- **Adding people.** Settings → People → *Add a person* (owner only). Give them the starting
  password yourself and ask them to change it under Settings → Your account. Everyone shares one
  workspace and can build and publish agents; only the owner adds and removes people.
- **Forgotten password.** There is no reset email. The owner removes the person and adds them again.
- **Changing your password** signs you out on your other devices.
- **API keys.** Settings → API keys. A key lets your own server use the API. It is shown once, when
  you create it: copy it then. Revoke a key the moment it might have leaked.

## 13. Tools and connectors

**Tools** let an agent look something up or do something in your own system. A tool is a web
address on your server.

1. **Tools → New tool.** Give it a name (like `check_order`), say when to use it, and enter the
   address.
2. Add the **values** your server needs (for example `order_number`, as Text).
3. Switch on **Ask the visitor first** for anything that changes something: a booking, a refund.
4. Press **Try it** to call it once, exactly as an agent would.
5. Open an agent's **Tools** tab and tick the tool.

Your server receives a POST with JSON: `tool`, `arguments`, `agentId`, `sessionId`, `endUser`. It
answers with text for the agent to use, within 8 seconds. Every call carries a signature made with
your signing secret (Embed and API), so your server can check it came from your workspace.

**Connectors** are servers that speak MCP, such as a calendar or a help desk. Add the server's
address, a token if it needs one, and optionally the names of the tools agents may use. Then tick
the connector in an agent's Tools tab. If a connector is down when a conversation starts, the agent
carries on without it.

**Activity** at the bottom of the Tools page lists every call agents made, newest first, with
whether it worked.

Addresses must be public. While building on your own machine, put `TOOLS_ALLOW_LOCAL=1` in `.env`
and run `make restart s=api` to allow `localhost` addresses.

## 14. Putting an agent on your website

1. Publish the agent.
2. Open its **Embed** tab (or **Embed and API**) and press **Create embed**. List the websites
   allowed to show it, or leave the list empty while testing.
3. Press **Copy button code** and paste the two lines before `</body>` on your page. A button
   appears in the corner; pressing it opens the agent. **Copy in-page code** gives a frame you can
   place anywhere instead.

Options on the `<meta-avatar>` tag: `label` (the button's words), `color` (`#rrggbb`), `position`
(`left` or `right`), `mode="inline"` with `width` and `height`, and `user-token`.

**Knowing who your visitor is.** By default a visitor is a random id kept in their browser. If your
users sign in to your site, have your server ask for a visitor token (`POST /embed/tokens` with an
API key and your own id for the user) and pass it as `user-token`. Memory is then tied to your user
and nobody else can claim it.

**Webhooks.** Under Embed and API, enter an address on your server. It is told when a conversation
ends (`session.ended`) and when a visitor needs a person (`handoff.requested`). *Send a test event*
checks it. Failed deliveries are retried twice and show up in Activity.

**Signing secret.** Shown under Embed and API. Use it on your server to check that tool calls and
webhooks are yours. *Replace secret* makes a new one; update your server straight away.

## 15. The Avatar Forge: an avatar from a picture

The Forge turns one picture of a face, a photo or a drawing, into a **portrait avatar**: the face in
the picture talks in time with the agent's voice, blinks, moves its head and shows expressions. It
takes about a minute.

**Before you start.** Choose a picture with one face, looking at the camera, mouth closed, well lit,
with the face filling a good part of the frame. JPEG or PNG, at least 256 pixels on the shorter side.
It is resized and cleaned (camera details such as location are removed) before it is sent.

1. **Avatar Forge → New avatar.** Say whose face it is: *a photo of me*, *a photo of another adult*,
   or *a drawn or made-up character*. Give it a name and choose the picture.
2. **Confirm.** Tick the four statements (they change with your choice above). What you confirm is
   kept as a record with your name.
3. **The check.** The picture is checked before anything else is done with it. It usually takes a
   few seconds.
   - *Passed*: go on to marking.
   - *Can't be used*: for example no face, several faces, nudity, violence, or a real person who
     looks under 18. The picture is deleted straight away.
   - *Waiting for the owner*: the check wasn't sure (or couldn't run). The workspace owner opens the
     avatar, looks at the picture and approves or rejects it.
4. **Mark the face.** Drag the five numbered marks: (1) and (2) the middle of each eye, (3) and (4)
   the corners of the mouth, (5) the bottom of the chin. In Chrome they are placed for you; check
   them. Arrow keys move a selected mark (Shift for bigger steps). The preview on the right follows.
   If a mark is in an impossible place, a message says which.
5. **Adjust.** *Eye size*: larger for big drawn eyes (watch a blink). *How far the mouth opens*.
6. **Try it.** *Make it talk* plays a few seconds of made-up speech; the gesture pad plays each
   gesture and expression.
7. **Add to my avatars.** A quick check makes sure the mouth opens and the picture's edges stay
   still. Then it is in your library: open an agent → Appearance → pick it.

**Who sees the picture.** You, the people in your workspace, and Google's Gemini for the check
(unless `FORGE_SCAN=off` is set, in which case the owner reviews every picture instead). Visitors
see it when they talk to an agent that uses it. Kept portraits are files in `assets/avatars/`, never
committed to git. Throwing an avatar away deletes its picture; the consent record stays.

**What a portrait can't do.** It has no body, so arm gestures show as small head movements. It looks
best facing the camera; it turns only a little. Hair or glasses very close to the eyes can bend during
a blink. For a full body, use a 3D character from the Avatars page.

## 16. Limits today

- One shared workspace: everyone who signs in sees the same agents. No password reset by email.
- Agents can't yet join Google Meet, Zoom or Teams calls.
- The avatar looks towards a visitor's face only in browsers with a built-in face detector.
- Tools and connectors must be public web addresses.
- Body language is chosen from the words of the reply. It knows English best; other languages get
  greetings, thanks, apologies and punctuation-based reactions.
- Avatars are 3D models or portraits made in the Forge, rendered in the visitor's browser. A full-body
  3D avatar from a photo is planned.
- Running on the free Gemini tier means daily limits and adults-only use.
