# Changelog

New possibilities. Fewer rough edges. See what each bigbud release brings to your everyday work.

## What's new?

- **[Meet bigbud voice](#introducing-bigbud-voice):** Talk through your work with your agent. Ask for what you need, hear what it did, and keep going. It's free and runs locally, with no API key needed, and you can use it in other apps too.
- **[Answer agents right in the chat](#answer-agents-right-in-the-chat):** Approve requests and answer questions without a pop-up, and know when another chat needs you.
- **[Bring a whole project into the chat](#bring-a-whole-project-into-the-chat):** Drag in a project from your computer or a remote machine. The agent knows where it lives and can start work there.
- **[Let bigbud handle the small writing](#writing-help-that-just-works):** Chat titles, commit messages, and handoffs now work more reliably, usually with no model to set up first. If the model you picked fails, bigbud can use one that worked recently and lets you know.
- **[Finish terminal commands faster](#terminals-that-keep-up-with-you):** Start typing in a bigbud terminal to see the rest of a command you've run before, then press **→** or **Tab** to insert it.
- **[Choose from more agents](#more-agents-to-choose-from):** Chat with Antigravity and oh-my-pi, or move from Cursor to Grok Build.

## v0.5.2 (26 December, 2026)

### Write Beautifully in bigbud

- **Write with the right tools built in:** Notes, Kanban tasks, and Markdown files now have formatting tools baked right into bigbud. In the desktop app, right-click as you edit to add headings, bold text, links, checklists, quotes, code, or a starter table. Press **Enter** in a list, and the next item is ready for you.
- **See your messages beautifully formatted:** Headings, lists, bold text, tables, links, and code in the messages you send now look as polished as the replies, on desktop, web, and mobile. Your older messages get the same treatment, and your agent still receives exactly what you typed.
- **Enjoy it in the composer too:** Press **Shift+Enter** to continue a bulleted list, numbered list, or checklist, and press it again on an empty item to finish. In the desktop app, right-click for bold, italic, code, lists, and headings. You'll see the Markdown symbols as you type, and the finished look once you send.

### Writing Help That Just Works

- **Skip the setup:** Chat titles, summaries, commit messages, pull requests, handoffs, and suggested prompts usually work without choosing a model first. **Automatic** uses the Codex, Claude, or oh-my-pi model that last finished a reply on your computer. With other agents, you may still need to choose one in **Settings → AI**.
- **Keep going when a model fails:** If the model you chose fails, bigbud can use one that worked recently instead. A notice tells you, with a button to update your choice. Your setting stays as it was.

### Clearer Modes and Permissions

- **Plan without losing your permissions:** Claude's **Plan** now has its own **Mode** list, next to **Permissions**. You can see what Claude may do once planning ends, and change it without leaving Plan.
- **Use Claude's default model without an error:** Choosing the 1M context option with Claude's default model no longer stops your message. Claude decides how much context that model gets.
- **Spot the new names:** **Access** is now called **Permissions** for every agent, and OpenCode's **Agent** list is now **Mode**.

### Reading Aloud, Your Way

- **Hear summaries with the AI you already use:** Spoken summaries of longer replies now work with Codex, Claude, Grok Build, OpenCode, and oh-my-pi, with no separate API key. bigbud sends the reply to your text generation model, which may be from a different provider than your chat, and it counts toward your usage. Local Ollama summaries are no longer available.
- **Hear the whole reply by default:** Reading aloud now starts with **Full response**, so nothing is sent to a model for a summary unless you ask. If you were using **Summary**, choose it again in **Settings → Voice**.
- **Stop it from the keyboard:** In a chat, press **Esc** twice or hold it to stop reading aloud.

### Mac Permissions in One Place

- **See what bigbud can access:** **Settings → AI → macOS permissions** shows whether Accessibility, Screen Recording, and Microphone are allowed, and what each one is for. **Open settings** takes you to the right page on your Mac, including the one for Full Disk Access.
- **Know why dictation won't paste:** If bigbud can only copy your words because Accessibility is off, it now says so and links to the fix.

### Voice Models Made Simple

- **Free up space whenever you like:** A red **Delete** button removes any voice model you downloaded in bigbud, even the one you're using. bigbud asks first, and tells you what will change if the model is in use.
- **Switch models with one click:** Downloaded voice models now have a clear **Select** or **Deselect** button in **Settings → Voice**.
- **Follow your downloads:** Voice model downloads now show a clear progress bar with the percentage and size, matching the rest of the app.

### Settings That Are Easier to Get Around

- **Go back and forward:** New arrow buttons step through the settings pages you've visited, just like in a browser.
- **Find things where you'd expect them:** Search settings now live in **Settings → General**, and your text generation settings are near the top of **Settings → AI**.

### Know How Much You Have Left

- **Check your limits without leaving chat:** Open **Help → Subscription limits** at the bottom of the sidebar to see how much you have left with each supported provider and when your limits reset. It checks when you open it. Use the refresh icon to check again, or choose **View full usage** for the details.
- **See up-to-date usage:** The Usage page and side panel refresh when you open them, then every five minutes while you can see them.

## v0.5.1 (25 December, 2026)

### Little Moments on the New Chat

- **Get a warm hello now and then:** A new chat can greet you with a short message and a light touch, such as gentle snow or a hat on the bigbud logo. Each moment ends on its own, and the effect fades while you type.
- **Celebrate the holidays:** Enjoy falling snow and a Santa hat from 20 to 30 December, then a New Year greeting until 2 January. bigbud also wears its Gift wrapped icon until then, unless you've picked your own. To keep it afterwards, click it in **Settings → Appearance**.
- **Choose how lively it gets:** Pick **On**, **Still only**, or **Off** in **Settings → Appearance → Moments**. Moments stay still if your computer is set to reduce motion. New ones can arrive between updates, but bigbud doesn't check for them when Moments is off.

### More Voices to Hear Replies In

- **Hear replies in more natural voices:** The installed app now offers free English voices that run on your own computer, with no API key. Choose Kokoro, in a smaller or full-quality version, the lighter Kitten, or Pocket TTS with Alba and Peter. They work on Mac, and on Windows and Linux computers with an x64 processor.
- **Find the right model faster:** **Settings → Voice** now uses clearer names, **Speech to text models** and **Text to speech models**, and both lists show a recommended model first.
- **Download a voice model once:** If you use more than one version of bigbud, such as the regular app and a beta, each one finds the models you've already downloaded in the others. Removing a model from one never deletes another's copy.

### A Steadier Message Box

- **Keep your place:** Opening a chat now lands right at the latest message. If you've scrolled up to read, you stay where you are when the message box changes size.
- **Lose the empty gap:** When the message box shrinks during a chat, the blank strip above it is gone, so you see more of the conversation.
- **Click without a miss:** The message box stays open while you press a button in it, so controls no longer move from under your pointer.

### Faster Search and Clearer Warnings

- **Find chats in a project faster:** Searching a project's chats could take a couple of seconds and hold up the rest of the app. Results now appear almost at once, and a search stops when you type something new.
- **See warnings only when they matter:** bigbud no longer says requests are slow when everything is fine, and tells you what is taking a while when something is. If it can't check which projects a chat can use, it tries again by itself, then offers **Check again**.
- **Rely on remote connections more:** On Mac and Linux, background Git checks give up after a few seconds when a server is out of reach, instead of hanging for more than a minute. Terminal sessions on a remote computer also stop reliably when asked.

## v0.5.0 (24 December, 2026)

### Introducing bigbud voice

Talk to your agents and hear them reply, with speech and voice models that run locally on your own computer. You can also use your voice to write in other apps, not just in bigbud.

- **Dictate on your own computer:** bigbud voice turns speech into text locally in the desktop app, with no API key. Open **Settings → Voice** and use a compatible speech model you already have, or download one. Your words go into the draft for you to review, and are never sent for you.
- **Hear replies aloud:** bigbud voice can read new replies using the voices installed on your computer. **Summary** reads short replies directly and sums up longer ones, while **Full** reads along as the reply arrives. You can change the speed while it speaks.
- **Use it outside bigbud too:** Dictate into other apps on your computer, such as your email or notes, or into a bigbud terminal. On some systems, or if bigbud can't insert your words, you copy the text and paste it yourself. It won't insert into password fields it detects.
- **Hold a key and speak:** Hold **Option+V** on a Mac or **Alt+V** on Windows, then release to finish. You can choose tap to toggle or another shortcut instead. Linux doesn't support hold to talk, and Wayland has no system-wide shortcut.
- **Decide where summaries are made:** bigbud tries your local model first. If that isn't available, **Use chat model as fallback** can send the finished reply to the provider and model that wrote it, which may count toward your usage. It is on by default when you use spoken summaries, and you can turn it off in **Settings → Voice**.
- **Moving from the old microphone:** This replaces dictation through OpenAI. Dictation is no longer available when you use bigbud in a web browser.
- **Set it up at your own pace:** The welcome tour now offers voice setup, with a practice recording to check your microphone. You can skip it and return later.
- **Tidy up what you said:** Optional cleanup removes clear filler words and false starts from English dictation. It is off by default and works offline.

### Bring a Whole Project Into the Chat

- **Drag a project into a message:** Drop a local or remote project from the sidebar into the composer. The agent learns where it lives and which chats are recent there.
- **Let the agent take work there:** Dropping a project also lets the agent start or message a chat in that project for your request, without asking you again.
- **Start work where it belongs:** If a chat can't reach another project you name, it can start a chat there and report back. You can turn this off in Settings.
- **Share notes and cards precisely:** Drag a note or Kanban card into the composer and the agent knows exactly which one you mean. Agents can also open and update your notes and cards again after a fix.

### Terminals That Keep Up With You

- **Finish commands you've run before:** Start typing a command and bigbud shows the rest as faded text. Press **→** or **Tab** to insert it. Nothing runs until you press Enter. Suggestions come from commands you've run in bigbud terminals and work offline.
- **Ask AI when history has no match:** Turn on **AI command suggestions** in **Settings → Terminal** to get a suggestion when you pause. It works with Codex, Claude, and oh-my-pi models, and each suggestion counts as a request on your account. bigbud sends the line you're typing, your folder, your shell and operating system, and up to five recent commands. It removes secrets it recognizes first, and never sends terminal output.
- **Stay in control of suggestions:** If your shell already shows its own, bigbud stays out of the way. You can turn history suggestions off or clear the saved commands at any time.
- **Type without the lag:** On slow connections, **Predictive typing** shows characters as you type them, then corrects them when the terminal answers. It is on by default.
- **Know when Pi needs you:** Finished-work notifications now cover Pi and oh-my-pi in terminals, and questions are shown separately from approvals. Antigravity's logo also appears beside a chat when you run it in a terminal.
- **Try terminals that survive a backend restart:** The optional background terminal helper is faster and restores screens more accurately. It is still a preview on macOS and Linux and stays off until you turn it on in **Settings → Terminal**. You can switch back at any time.
- **See text restored correctly:** With the background helper on, emoji and accented characters come back properly when you return to a terminal.
- **Try lasting terminals on a remote Linux host:** **Persistent Direct SSH terminals** can keep new terminals on that host running after you quit bigbud, until they have been idle for a while. This preview is optional and installs nothing until you choose **Install & start**.

### Answer Agents Right in the Chat

- **Approve without a pop-up:** Permission requests now appear in a **Permission needed** card at the end of the chat, instead of a window that interrupts what you're doing.
- **Answer questions the same way:** Agent questions have moved from the composer into a matching **Question** card, so your message box stays clear.
- **Know when another chat needs you:** A notification with **Open** appears when a different chat asks for permission or has a question.
- **Choose what happens if you're away:** Set how long permission notifications stay, and whether an unanswered request keeps waiting, is declined, or is approved once. It keeps waiting unless you change it.

### More Agents to Choose From

- **Chat with Antigravity:** Use Google's Antigravity as a provider, with its own models, thinking levels, Plan mode, questions, and approvals. Turn it on in **Settings → Providers**. It has only been tested on macOS so far.
- **Chat with oh-my-pi:** oh-my-pi is now a separate provider, so you can use it alongside Pi. Turn it on in **Settings → Providers**.
- **Move from Cursor to Grok Build:** Cursor's command-line tool is now Grok Build, and bigbud uses the new name. It works with Grok Build 2 and the older Cursor tool, and shows Grok Build usage limits.
- **Start with a provider that's ready:** New chats prefer a provider you used recently or are signed in to, instead of always starting with Codex. Your own choice still comes first.
- **See their usage too:** **Local history** on the Usage page now includes oh-my-pi and Grok Build.

### A Smaller Download and a Newer Copilot

- **Download Copilot only if you use it:** bigbud no longer includes GitHub Copilot, so the app is smaller for everyone. If you use Copilot, install it once from **Settings → Providers → GitHub Copilot**. If a compatible version is already on your computer, bigbud keeps using it.
- **Update your Copilot once:** bigbud now works with the latest generation of Copilot. If you downloaded Copilot in bigbud before, open **Settings → Providers → GitHub Copilot** and choose **Update**. Your sign-in and chat history stay.
- **Get clear help when versions don't match:** If your Copilot is too new or too old, bigbud tells you how to fix it. **Settings → Maintenance** also warns you before offering a Copilot update that may not work inside bigbud yet.
- **Stop a reply without getting stuck:** If Copilot can't stop a reply, bigbud closes that Copilot session so you can keep chatting.

### Keep Chatting While Subagents Work

- **Send without waiting:** When only background work is running, your message goes straight to the main agent instead of joining the queue.
- **Follow more subagents:** See subagents from OpenCode, Muse, and Grok Build in the chat, answer their approvals, and stop them. OpenCode subagents are available for local chats with full access.
- **Keep replies in the right place:** When an agent reports back after its turn has ended, the update appears as its own reply instead of being added to an earlier one.

### Choose How Your Agent Works

- **Set a starting access level:** Choose the access new chats begin with during setup or in Settings, with a different default for each provider if you like.
- **Use the choices your provider offers:** The chat menu shows your provider's own modes. Switch Claude to Plan or choose a different OpenCode agent for one chat without changing your defaults.
- **Keep child chats in step:** A chat started by an agent now follows its parent's access. Change it yourself and it stays that way until you choose **Follow parent**.

### Update Your Tools From bigbud

- **Update more tools in one place:** **Settings → Maintenance** can check for new versions of the tools you use with bigbud and update many of them for you, including Codex, Claude Code, Copilot, and Pi. What it can update depends on your computer and how you installed each tool. If bigbud can't update one, it tells you why.
- **Check on your schedule:** Choose how often bigbud looks for new versions and when automatic updates may run. Check a single tool at any time with **Check now**.
- **Update bigbud when you quit:** On supported Mac and Linux builds, a downloaded update can install when you quit during your maintenance window, if no work is running. Updates pause on battery or metered connections unless you allow them.
- **Keep working during an update:** Only chats that use the tool wait. Their messages queue and send afterwards.
- **Get help when an update fails:** bigbud prepares a chat with the details and a request to fix the problem. You decide whether to send it, or let bigbud send it for you.
- **See what will change first:** If an update would change other packages or restart a service, you see the full list before anything runs.
- **Use your own update command:** If bigbud can't update a tool, type the command you would use yourself, whether that is brew, npm, pnpm, or curl. This isn't available on Windows.
- **Add your own tools:** Give any tool a name and an update command, and choose whether bigbud updates it automatically during your maintenance window. Add its website to show its icon.

### A Calmer Place to Write

- **Start with a compact composer:** The message box in the main chat stays small until you need more room, then grows as your message wraps onto a second line.
- **See what really happened:** Work logs mark failed commands clearly and can show how many tests passed or failed in supported Codex runs.
- **Know when you last fetched:** The Git panel shows when bigbud last fetched, says when a fetch fails, and quiets **Fetch** just after your branch has synced.
- **Give notes more space:** Collapse the notes list to focus on the open note. Notes also fit narrow panels better.
- **Read long tasks comfortably:** Long commands, links, and paths wrap inside the Tasks panel, with **See more** for the rest.
- **Copy a project's location:** Right-click a chat and choose **Copy project path**.
- **Read menus more easily:** Menus use one consistent style, and long lists in Settings scroll within the window.

### Make bigbud Look Like Yours

- **Pick an app icon:** Choose from eight icons, including Midnight, Chrome, and Silent night. Turn on **Seasonal icon** to use Santa bud from 1 to 26 December.
- **Find your visual choices together:** **Settings → Appearance** now holds the theme, window material, time format, and app icon. The floating assistant's look is in **Settings → AI**, with its other options.
- **See times your way:** Your 12-hour or 24-hour choice now applies in more places across the app, and the mobile companion has its own setting.

### Change Shortcuts Without Editing a File

- **Record a new shortcut:** **Settings → Keybindings** lets you search for an action, press the keys you want, and reset anything you change.
- **Spot clashes early:** bigbud shows when two shortcuts conflict before they get in your way.

### Stay on Top of Requests From Your Phone

- **See every waiting decision:** The mobile companion gathers chats that need you in one list, with an indicator in the header.
- **Trust what you're answering:** bigbud checks that a request is still current when you open it, and keeps waiting requests visible through busy replies and reconnects.

### More Reliable Every Day

- **Stop means stop:** **Stop** and **Stop & send** now reach Devin and Grok Build while they are working, instead of waiting for them to finish.
- **Recover from a failed start:** A chat no longer gets stuck when a provider fails to start a reply, and your next messages can continue.
- **Quit when you're finished:** On Mac, closing the last window now quits bigbud and stops active local work. An open floating chat or mascot keeps it running.
- **Keep OpenCode working:** Newer OpenCode versions no longer fail to start, and folders with their own agent instructions no longer interrupt a reply. OpenCode rules that always require approval are respected, even with full access.
- **Send Mac screenshots to Claude:** Images copied in the Mac's TIFF format are converted when you send them, instead of leaving the chat stuck.
- **Run lighter in the background:** Database checks on large histories finish much faster and use less of your computer.
- **Get titles and summaries more often:** bigbud retries when your computer is busy, and only shows a warning when every option has failed.
- **Keep closed previews closed:** Closing a file preview returns you to the file tree instead of reopening the file.
- **Transfer folders with many files more smoothly:** The remote agent does less repeated work as each file finishes.
- **Set up computer use more safely:** If installing or repairing computer use is interrupted, bigbud can return to the last working version.

## v0.4.3 (9 December, 2026)

### Switch Chats Between Worktrees

- **Choose where a chat works next:** New messages and queued prompts use the selected checkout, while a turn already in progress stays with the checkout where it started.
- **Keep Git changes with the right checkout:** Branch history, checkpoints, and rewind operations stay tied to the worktree where the work happened. If a worktree is removed, you can get the same chat sending again without starting over.

### Review Usage From Local History

- **See provider usage alongside bigbud usage:** The Usage page and panel can show token counts from local session files for supported providers.
- **Choose to enable it:** bigbud asks before reading local session files. Message text is not saved or uploaded, and the view explains when some usage data could not be counted.

### Find Recent Files and Folders Again

- **Return to recent files and folders from the Files panel:** Open your recent list even when no file is open. Recent folders are remembered per project, including their original location.

### See Where Your Transfers Landed

- **See what was transferred:** Transfer history shows file sizes and paths, including the actual Finder destination if a file was renamed. Clear completed transfers from the panel without deleting the saved files.
- **Keep transfers moving reliably:** Remote transfers better handle agent activity while preparing files. If a copy to Finder succeeds but its history entry fails to save, you can retry the update without copying the file again.

## v0.4.2 (5 December, 2026)

### Smoother Drag and Drop on Mac

- **Use the same drag in Finder and bigbud:** Drag a remote file from the Files panel to Finder to download it, or into the chat to attach it. If Finder dragging is unavailable, you can still drag the file within bigbud.

### Sign In to SSH Hosts More Safely

- **Verify the host before entering a password:** bigbud asks you to trust an SSH host key before it requests credentials.
- **Get clearer sign-in prompts:** SSH password and verification dialogs are tidier, and new SSH connections handle workspace matching more reliably.

## v0.4.1 (4 December, 2026)

### Work With Files Across Machines

- **Follow transfers as they happen:** The Transfers panel shows progress for individual files and lets you pause, resume, or cancel transfers. You can also pause or cancel all transfers and remove temporary transfer files from a host.
- **Move remote files to your Mac:** Drag a remote file to Finder to save it. bigbud can offer to install its remote agent for faster, resumable transfers.
- **Create and delete in Files:** Add files and folders from the Files panel. Deletion asks for confirmation and explains whether the item goes to Trash or is permanently deleted.
- **Recover a file edit:** If a file changes on disk, compare it with your draft and choose which version to keep. Failed saves offer options to check the disk and retry.
- **Open text with the right encoding:** Reopen a file using a chosen encoding or automatic detection. Files that cannot be saved safely in their original encoding show why they are read only.

### Terminals That Stay Where You Left Them

- **Open terminals when you need them:** New chats no longer start a terminal automatically. Terminal views stay available as you switch between chats and projects.
- **See and close running terminals:** The sidebar shows running terminals. A popover lists them and offers **Close all**. bigbud asks before closing a terminal with a running process.
- **Try keeping terminals across restarts:** The opt-in terminal host can keep local and Direct SSH terminals running across backend restarts. It offers idle warnings, a terminal limit, and a summary of terminals closed while bigbud was away.

### More Control Over Remote Work

- **Change how a workspace connects:** Switch its connection type in place and open **Edit remote workspace** from a chat's context menu. bigbud closes the workspace's terminals before changing the connection.
- **Review server identity:** SSH sign-in can show a server fingerprint for you to verify and trust, including when a connection uses a jump host.
- **Handle SSH sign-in in bigbud:** Answer password and multi-step verification prompts in the app. SSH configuration commands ask for approval before they run, and changed commands ask again.
- **See connected hosts in System Monitor:** SSH hosts now appear in the monitor.

### Smoother Everyday Work

- **Keep queued work moving:** Eligible queued prompts can resume after another prompt is removed, while your decision to hold the queue is respected. Approval and input requests remain visible during busy sessions.
- **Recover a held message:** Move a held queued prompt back to a draft to review or edit it before sending.
- **Choose reasoning effort for delegated chats:** An agent starting a chat can select a supported reasoning effort for its chosen model.
- **Delete chats and use Sidecar more reliably:** Fixed a terminal cleanup issue that could block chat deletion. Sidecar chats no longer appear in the main sidebar, and deletion failures explain the reason.
- **Discard changes from the Git panel:** Discard changes without leaving the panel.
- **See subscription refresh results:** Usage shows whether each provider's allowance was updated, cached, unavailable, or could not be refreshed.
- **Follow a consistent header:** Project and chat headers use the same breadcrumb style as Settings, with long titles fitting the available space.
- **Set a browser tab limit:** Choose the maximum number of built-in browser tabs in Settings. Opening another tab at the limit replaces the oldest one.
- **Start with a quieter sidebar:** The sidebar starts in a calmer state each time you open bigbud.

### More Dependable Releases

- **Install reliably across platforms:** Fixed release and CI failures affecting Linux, musl, and Windows builds.

## v0.4.0 (21 November, 2026)

### Run bigbud on Your Own Linux Server

- **Keep work going after you close your laptop:** Set up bigbud's backend on a Linux server you own, such as a VPS or virtual machine. Chats, providers, and terminals run there, and work that is underway can finish even while your laptop is away.
- **Open a server in its own window:** **Open remote backend** in the desktop sidebar opens a separate window for each set-up server. Each window keeps its own saved state, and one folder cannot be used by both your laptop and the server at once.
- **Update the server without losing work:** **Settings → About → Remote backend** shows available updates. Updates wait for running work, and bigbud asks before interrupting anything. If a new version fails to start, the server returns to the previous version automatically.
- **Install remote agents more safely:** bigbud only accepts remote agent and server builds signed with its own release key. Installing a newer remote agent replaces older builds by default once the new one is running.

### Install and Remove the Remote Agent With Less Effort

- **Use download links that keep working:** `https://bigbud.app/download/beta/remote-agent` always points to the newest beta's install script, and `latest` and release tags work the same way. The command bigbud copies uses these links, and unknown pages on bigbud.app now show a real **Page not found** instead of the homepage.
- **Install by saving:** Choosing the remote agent in **Edit remote workspace** and saving installs or updates it without an extra dialog, skips a build that is already running, and removes older versions once nothing uses them. Status reads **Running now**, **Downloaded update** and **Backup version**, and tells two builds of the same version apart.
- **Manage every host from Settings:** **Settings → Remote agents** lists every saved host, connected ones first and disconnected ones greyed out, without connecting just to check. **Remove agent** deletes only `~/.bigbud/agent`, lists anything still running instead of stopping it, and can switch that host's workspaces to Direct SSH.

### Search Everything From One Place

- **Search wider than the current chat:** **Mod+F** searches the current chat, the current project, your saved bigbud conversations, your other projects, this computer, and connected remote hosts. Results are grouped in that order, and more load as you scroll.
- **Find files on this computer:** **Search this computer** uses Spotlight on macOS, Windows Search on Windows, and the system file index on Linux, which can be up to a day old. Files bigbud cannot show itself open in their usual app. Programs are only shown in their folder, never launched.
- **Search remote hosts without surprise connections:** **Search connected remote backends** covers hosts that are already connected, including ones with an open remote terminal. bigbud never connects to a host just to search it, and hosts that need a newer remote agent show a quiet notice.
- **Match regardless of capitals:** Every search ignores letter case, while exact-case matches still rank first. Both search settings start on and follow your **File Access** choice, so **No access** turns off searching this computer.

### Find Files by Name Anywhere

- **Open any file by name:** **Mod+P** finds files by name in the current project, your other projects, this computer, and connected remote hosts. Current-project results appear immediately, without waiting for slower sources.
- **Get the same ranking everywhere:** Local and remote results use the same fuzzy ranking, so a file ranks the same wherever it lives. More results load as you scroll.

### Orchestrate Work From a Single Thread

- **Ask a chat to help in another project:** Have an agent message, rename, move, or snooze chats in any of your projects, including remote ones, or start a new chat there. Checking another chat's status works anywhere, without a prompt.
- **Point it at a chat and it just happens:** Attach a chat from another project and ask. The agent acts without an extra question. Chats in the same project, and chats the agent started for you, work as before.
- **Answer only when it matters:** bigbud asks when an agent wants to change a chat you didn't point it to. Click **Allow** or **Deny**, or just reply yes or no. A yes lets that chat work in that project until bigbud restarts; a no stops only that one change.
- **Stay in control:** bigbud checks your answer itself, so an agent cannot approve on your behalf, even with full access. The other chat keeps its own access settings and approvals.
- **Talk back and forth:** The other chat can reply to the thread that asked, and messages from another agent stay labelled as theirs, never as yours.

### Mobile Remote Control on Every Release Channel

- **Use your phone with stable, beta, and development builds:** Each channel uses its own Tailscale Serve port, so several can serve your phone at the same time. Stable keeps its existing address, so current pairing links keep working.
- **Take over a route another bigbud left behind:** If an older or different bigbud build already uses this channel's address, Settings explains why and offers **Take over** after confirmation. Phones paired with that other build stop reaching it until it is set up again, and routes to other services are never changed.
- **Stay connected more reliably:** Reconnecting, switching between computers and servers, and revoked sessions are handled more predictably. Each host keeps its own drafts, and messages with an unknown delivery outcome are never sent twice.

### Never Miss Finished Terminal Work

- **Keep terminal-only chats near the top:** Pressing Enter in a chat's terminal counts as activity, so chats used mainly through the terminal no longer sink. The hover card shows **Last terminal activity**.
- **See when long commands finish:** When a command that ran for at least a minute finishes in a pane you aren't watching, its chat moves to **Needs you**. A terminal icon marks it, red when the command failed and green otherwise, with a toast and desktop notification that follow your notification settings.
- **Know when terminal agents finish:** **Detect when terminal agents finish** is on by default. bigbud sets this up automatically for Claude Code and Codex in its own terminals, without changing your config files, and offers copyable snippets for OpenCode and herdr.

### Hand Work to Another Host

- **Pair hosts you trust:** **Settings → Peer hosts** pairs this backend with other bigbud servers. Each pairing confirms the host's identity and can be revoked at any time.
- **Let an agent delegate across hosts:** An agent can start a task on a paired host and follow its progress, even when your laptop is offline. Delegated work never gets more access than the chat that started it, and the status shows when the remote task is waiting for an approval on that host.

### Paste Images and Files Into Terminals

- **Give terminal AI tools your images:** Pasting an image saves it as a private file and pastes its full path, which Codex, Claude Code, OpenCode, and Gemini can read. Copied files paste their real full paths, and text in the clipboard still pastes as text.
- **Paste into remote terminals too:** Images and files are uploaded automatically to the machine the terminal runs on, with a toast showing the host and size. Dropping files into a remote terminal works the same way.
- **Keep pasted files in check:** Pasted files are removed when the terminal closes or restarts. The default limit of 20 MB per file can be set between 10 and 200 MB in **Settings → Terminal**.

### Answer Agent Questions Without Leaving the Composer

- **Answer in one place:** Agent questions appear in a panel above the composer, with clickable options, typed context, and **Next** and **Submit** to move through several questions. Attached files follow your answer in a labelled message.
- **Get clickable questions from more providers:** Codex can ask in **Default** mode, Pi gains an ask tool, and Devin's questions use the same panel. Codex also defaults to a model that ChatGPT sign-ins accept.
- **Read options more clearly:** Repeated option descriptions are hidden, and single-choice questions no longer promise more than one pick. Your draft from another chat no longer leaks into an arriving question.

### A Friendlier First Launch

- **Get started in one short tour:** First launch offers an optional, skippable tour. Tell bigbud what to call you, see the AI providers it found, and choose file access. You can reopen it from **Settings → About → Show welcome tour**.
- **Be greeted by name:** Finishing the tour opens a new chat that welcomes you by name.
- **Answer macOS once:** Your **File Access** choice also covers search, including iCloud Drive and other cloud folders. macOS asks for access when you choose, instead of in the middle of a search.

### A Window That Feels All of a Piece

- **See your desktop through the whole window:** When **Window Material** is translucent, the chat, headers, composer, terminal, right panel, **Files** previews, including notebooks and the editor, and **Settings** all let your wallpaper show through, not just the sidebar. **Solid** keeps every surface opaque.
- **Read the layout at a glance:** The sidebar and right panel share one tone, and the chat and terminal sit a shade deeper, in both translucent and solid modes.
- **Resize with a quiet edge:** Both panel edges show the same thin line when you hover or drag them, and light mode no longer shows a dark line beside the sidebar.
- **Browse files beside your code:** In **Files**, the file tree sits next to the open file instead of covering it. Hover the **Files** icon or the file's right edge to open it, or click the icon to keep it open until you click again.

### A Terminal That's Easier to Set Up and Arrange

- **Find every terminal option on one page:** **Settings → Terminal** has its own page, grouped by task. Settings are ordered from setup to workspace tools, preferences, and data.
- **Split the way you work:** **Mod+D** splits the focused terminal to the right and **Mod+Shift+D** splits it down, so you can mix layouts. A compact **Terminal actions** menu offers search, rename, refresh, and new or different shells.
- **Choose your default shell:** Pick the shell new local terminals use. Saved choices that are no longer available stay visible, and existing terminals keep running unchanged.
- **Start remote terminals after switching to the agent:** A chat's terminal on a host that moved from Direct SSH to the bigbud remote agent starts a fresh shell instead of failing, and **Retry terminal startup** and **Close** work again.
- **Recover an uncertain terminal:** When bigbud can't confirm a remote shell started, you can dismiss its pane or open a fresh terminal in the same place. bigbud warns that the remote process may still be running.

### More Reliable Sessions and Cleanup

- **Run several sessions at once without hangs:** Fixed a backend freeze when several sessions started at the same time. Backend shutdown no longer waits about 20 seconds when clients are still connected.
- **Delete reliably:** Project deletes no longer time out after their chats are removed, retention deletes no longer stay stuck as deleting, and deletion works on Linux ARM and remote servers.
- **Send long messages:** The general size limit on messages has been removed, while recovery keeps its own limits.
- **Use computer use in beta builds:** Computer use starts in beta and other channel builds. Channel names appear in lowercase, such as **bigbud beta**.
- **Update on slower Windows PCs:** Windows updates no longer fail when the pre-install safety check runs slowly. It allows more time and retries once before giving up.

### More Dependable Providers

- **Recover chat titles automatically:** Title and summary generation retry briefly and survive restarts. If they still fail, an amber notice points you to **Rename**.
- **See real provider status on remote workspaces:** The model picker explains the actual problem, such as a missing sign-in, instead of claiming a provider doesn't support remote workspaces.
- **Keep providers available:** Pi recovers from a lock left by an interrupted update, and Muse reports a warning instead of appearing ready with no models.

### Clearer Visual Replies and Browser Pages

- **Open sources from visual replies:** Links in visual replies open when clicked, and agents are guided to use visuals for research, comparisons, and small sets of figures.
- **Read visuals in any theme:** Visual replies stay readable in light and dark themes, even when an agent picks its own colors.
- **See web pages as intended:** Pages that don't set a background show the browser's normal light or dark canvas instead of bigbud's panel behind them.

### Notifications You Can Trust

- **Trust task-completion notifications:** **Task completed** appears only after a turn has truly finished with nothing left to do. Agent updates have their own notifications.
- **Close every notification:** Notifications close reliably in the desktop app and dismiss themselves after a time based on severity. A dismissed warning stays away for five minutes unless it gets worse.
- **Read notifications, comments, dialogs and menus clearly:** Notifications, comment boxes (including **Comment on selection** and saved annotations), the **Cmd/Ctrl+F** and **Cmd/Ctrl+P** palettes, the **Tasks** panel, **Sidecar**, the floating file tree, dialogs, menus, popovers and tooltips stay solid even with a translucent **Window Material**, so text behind them never shows through. Notifications keep their severity colour.

### Small Changes That Remove Friction

- **Stop an agent with Escape:** Press **Esc** twice quickly to stop a running chat, just like clicking **Stop**. A hint appears after the first press, and a single **Esc** keeps its usual meaning.
- **Return to where you were in Settings:** Settings reopens on the last page and scroll position you left, until bigbud restarts.
- **Enjoy a calmer timeline:** Activity header actions, such as copy on work logs, appear on hover or keyboard focus. Touch screens keep them visible.
- **Open non-git folders without errors:** The Git and Diff panels show a quiet message for folders that aren't git repositories.

## v0.3.3 (8 November, 2026)

### Start a Project With Just a Name

- **Start with a name:** Leave **Folder (optional)** empty and bigbud creates a workspace for you. You can also choose an existing folder.
- **Change folders without losing your project:** **Edit project** preserves chats, notes, cards, and history. Choose **Switch without moving files** or **Transfer files** for a populated managed workspace. Transfers copy to an empty folder and keep the original, without merging or overwriting files.
- **Recover interrupted folder changes:** Saved recovery details prevent transfers from being blindly repeated after a restart or lost response. Before changing folders, stop active work, close project terminals, and detach worktrees. Muse context resets need confirmation; OpenCode V2 relocation remains disabled pending live checks.

### Keep Present Focused With Inyosira

- **Keep your active list manageable:** **Keep Present focused** starts with a soft target of seven chats across your projects. Inactive chats move to Later after their protection period. Working chats can stay above the target. It is on for new installations; existing users can choose whether to enable it.
- **Give recent activity time to settle:** **Protection after activity** defaults to five minutes, adjustable from two to ten. Idle timing survives restarts and sleep. Automatic moves no longer reset it, while deliberate moves and snoozes keep their grace periods.
- **Protect quiet terminal work:** Running programs and background tools keep chats active even without new output. An unused shell does not. Finishing terminal work starts a fresh quiet period before a chat can move.
- **Undo automatic moves:** **Moved to …** notifications offer **Undo**. Old notifications do not replay after reconnect. If the native organizer becomes unavailable, automatic moves pause with an explanation. Manual organization still works.
- **Spot what needs you:** An amber pointing hand marks **Needs you** when chats are waiting. Empty headings stay quieter, and keyboard jump hints no longer shift chat rows.

### Disconnect Remote Workspaces Without Removing Them

- **Pause a saved SSH connection:** **Disconnect** keeps the workspace and its history. Your choice survives restarts. Automatic connection attempts and remote monitoring stay paused until you choose **Connect**.
- **Know what will stop:** bigbud asks before disconnecting running work and warns when workspaces share a connection. Active turns stop. Direct SSH terminals and commands end; remote-agent terminal processes can stay on the host and reattach later.
- **Reconnect from the workspace row:** Click it or press Enter or Space to connect. Saved chats remain readable offline. Sending work or opening a terminal offers **Connect**. Red status dots distinguish **Disconnected** from **Unavailable** by label and turn green when connected.

### Lighter Loading for Larger Chat Histories

- **Load less at once:** Startup, the sidebar, and chat history use smaller pages to reduce memory use. Recently viewed chats stay ready; older details reload when needed.
- **Read back without losing your place:** Chats start with the latest 15 messages. Scroll up to load more without shifting your reading position. Older work logs load when expanded, with retry controls if loading fails.
- **Open long replies in stages:** Large messages offer **Show full message**, then **Load more** if needed. Copy, export, and handoff still use the full text.
- **Reveal a few more chats:** **Show 4 more** loads the next four chats in Projects or Inyosira, following your selected order.

### Cleanup That Follows Your Saved Settings

- **Let your saved retention policy work again:** Stale session records and abandoned tasks no longer block old-chat cleanup. Active work stays protected. **Latest cleanup** in **Settings → Threads** explains skipped chats.
- **Review retention before updating:** Scheduled cleanup uses your saved policy without asking again. Previously blocked chats may now be deleted, including those in Later or Done. Inyosira groups do not prevent deletion. Choose a longer period in **Settings → Threads** before updating if needed.
- **Keep internal records under control:** Maintenance clears old internal records in small batches. It preserves what recovery, active work, and organization undo still need. This cleanup does not delete messages or remove recorded usage attribution.
- **Clear abandoned attachments safely:** Unreferenced managed files wait seven days, then spend seven more in internal trash before deletion. Referenced files and active uploads stay protected. Stale temporary uploads left by crashes can also be removed.
- **Reduce cleanup overhead:** Maintenance adjusts batch sizes, does fewer repeated checks while busy, and retries failures. Recent-history protection uses server timing once enough samples exist, reducing reliance on message senders' clocks.

### Reclaim Database Space With Clear Progress

- **Return unused space to disk:** **Compact database** in **Settings → Threads** is offered when unused space exceeds both 25% and 500 MB. Preview the size and confirm before starting. Compaction does not delete chats, messages, or settings.
- **Follow progress while bigbud pauses:** Turns, sync, and other actions wait during compaction. A progress overlay keeps this visible. Smaller background steps reclaim space afterward.
- **See when cleanup needs attention:** Diagnostics shows the backlog, cleanup rate, and latest error. Warnings highlight blocked or growing backlogs. Read-only database-size and connection-health scripts help with troubleshooting.

### More Stable Sessions Under Load

- **Use less memory for recovery:** Large recovery snapshots are processed in smaller pieces instead of repeatedly loaded whole. Integrity checks still run before restoring saved state.
- **Keep updates flowing after a timeout:** Fixed chats appearing frozen while agents kept working. Reconnecting now restores the live-update subscription.
- **Choose what happens after a crash:** Interrupted turns offer **Continue** or **Dismiss** and explain that the outcome is unknown. Work is not resent automatically. A fatal database-worker failure now lets the desktop restart the backend instead of leaving it unable to save.
- **Avoid needless rescans:** Unrelated provider logs no longer trigger repeated agent and skill discovery. Overlapping refreshes are combined.
- **Reduce pauses during saves:** Database writes sync to disk at checkpoints rather than after every commit. Writes stay atomic, but a power loss or operating-system crash can lose changes since the last checkpoint.

### Dates That Make Chat History Easier to Follow

- **Recognize older messages:** Timestamps show today's time, **Yesterday**, or an older date. They refresh at midnight and after wake or timezone changes. Your time format and response durations stay intact.
- **Fit actions into narrow panes:** Message dates sit alongside action icons, visible on hover or keyboard focus for your messages. Footers wrap without overflowing.

### Usage That Loads One Section at a Time

- **See ready information sooner:** Usage sections load independently on the page and side panel. Available subscription limits stay visible while summaries load. Provider setup and pending limits have separate indicators.
- **Keep numbers visible during refreshes:** Loaded summaries stay visible if a refresh is slow or fails, with less layout jumping. Closing one window no longer cancels another window's shared usage lookup.

### More Consistent CLIProxy Sessions and Chat Titles

- **Keep your Claude Code setup with CLIProxy:** CLIProxy uses shared settings and hooks while keeping your selected connection and model. Supporting agents gain progress reporting and individual **Stop** controls. Access modes and approvals stay unchanged.
- **Recover automatic titles:** Completed title work no longer blocks title recovery. CLIProxy titles also use the shared generator with your selected connection and model.

### Small Changes That Remove Friction

- **Expand changed files when needed:** Changed files start collapsed, with file and line-change totals visible. Open the section for the file tree and diff controls. It remembers your choice as you scroll.
- **Spot conversation references:** **Cite** now uses the primary button style. Attached chat references use bigbud's shared chat icon and still link to their source.
- **Avoid locked files during Windows updates:** The installer closes bigbud and its installed helpers before replacing files. This interrupts work running in those processes.

### Verification Still in Progress

- Inyosira passed packaged-backend checks on Apple silicon Macs and Linux sidecar checks under emulation. Full Windows, Intel Mac, and Linux desktop checks remain open, along with signing, release, and large-data checks.
- Live checks are still needed for remote disconnect and reattachment, retention, and compaction. Packaged-app connection and memory measurements are also pending.
- OpenCode V2 folder relocation remains disabled. CLIProxy helpers still need live checks for nested agents, resume, and concurrent work.

### More Reliable OpenCode Recovery

- **Recover chats after OpenCode updates:** bigbud can safely repair unchanged plugin installation metadata and recover retained thread-tool ownership before replacing a managed plugin. Native sessions and chat history stay intact, and conversations are never replayed to recover them.
- **Continue conversations after reconnecting:** OpenCode’s default model variant is recognized consistently, so a harmless provider response difference no longer prevents a saved chat from continuing. Compatibility checks and ownership safeguards remain in place.

## v0.3.2 (5 November, 2026)

### Organize Your Work With Inyosira

Inyosira means **breathe**. Be fully present with what truly matters in this moment. Your attention is finite; it does not have to belong to everything at once. Some things need you now, others can wait, and finished work deserves to rest. Inyosira is an invitation to make those distinctions—to choose what deserves your attention, and let the rest step back.

- **See what matters across your projects:** Switch from **Projects** to **Inyosira** to group chats into **Present**, **Needs you**, **Later**, and **Done**, with clearer spacing between headings and chats and their project or workspace shown beneath. Expanded headings always show counts, including zero and unloaded chats; unavailable totals are marked rather than guessed. Your arrangement and groups are remembered, and loaded chats follow recent user-message activity. Switching views does not restart chats or change their projects.
- **Put chats where they belong:** Drag chats between groups, use **Move to** for one or several chats with only **Present**, **Needs you**, **Later**, and **Done** as destinations, or ask a supported agent to move or snooze them. Agents wait for your choice before moving completed work to Done or Later. Organizing does not stop running work, archive chats, or claim that a task succeeded.
- **Find the work waiting for you:** New approvals, questions, and delegated model choices move chats to Needs you. Deliberately opening one returns it to Present without answering or approving anything; sending a new message also brings a chat back to Present.
- **Come back to a chat later:** Right-click a chat and choose **Snooze for…** for short duration choices such as **10 mins** or **1 hour**, or **Custom duration…**, starting at 10 minutes and adjustable from 2 minutes to 24 hours. An existing wake time and **Cancel snooze** appear separately above the durations. A clock before the provider icons marks snoozed chats and shows their wake time on hover. They wait in Later and return to Needs you when due, including after restart or wake. Snooze is a reminder—not a scheduled agent run—and does not send a notification.
- **Keep your active list manageable:** Each group starts with four chats plus your active chat if it falls outside the preview. Use **See more (n)** and **Show less** independently in each group for the current session, and **Load more (n)** to fetch more chats; remaining counts appear when known. Projects uses the same four-chat previews and list controls, while keyboard navigation, numbered jumps, and range selection follow visible chats rather than hidden rows. Two rules are on by default: idle Present chats move to Later after 10 minutes, and older Present or unsnoozed Later chats move to Done after a day without activity. Adjust the timeouts, choose Done for idle chats, or disable either rule in Settings → General → Idle threads. Working chats, queued work, unanswered requests, and active snoozes are protected.

### Resource Warnings Without Watching the Monitor

- **Catch sustained resource pressure:** Desktop background monitoring is on by default while bigbud is running, even with System Monitor closed. In-app warnings highlight sustained high CPU or memory use, low disk space, and critical temperatures where supported. Monitoring does not send operating-system notifications or keep running after you quit bigbud.
- **Choose when bigbud should warn you:** Find **Background resource alerts** in **Settings → Notifications**, with rules tucked under **Edit alert rules** instead of crowding System Monitor. Edit warning thresholds, add rules for your computer or bigbud, snooze alerts, restore defaults, or disable background monitoring. bigbud memory and disk free-space limits are shown in GiB, and warning toasts offer **Alert settings** to take you straight there. bigbud rules can include attributed tools started by agents. Preferences and cooldowns are saved locally; recent monitoring history stays in memory rather than becoming a permanent activity log.
- **Give your agent useful troubleshooting context:** With background monitoring enabled, bigbud automatically adds a compact resource summary to messages sent to your provider when readings are available, excluding process names and lists from that automatic summary. Codex, Copilot, Claude, and OpenCode V2 can request more detail, including processes, recent trends, and alert rules. Readings describe the desktop computer—not a remote workspace—and unavailable metrics are not treated as zero. Resource inspection is read-only; agents are instructed to change alert settings only when you ask, and monitoring never starts an AI turn or controls processes.

### See How Your Remote Server Is Doing

- **Monitor a connected Linux VPS:** Choose a connected, saved SSH workspace in System Monitor or its side panel to see that server's CPU, memory, storage, and network activity, with temperatures where available. Monitoring uses read-only SSH commands without installing or starting a remote agent.
- **Find resource-heavy processes:** Search and sort the captured process inventory by CPU, memory, name, or PID, page through results, and inspect individual processes. Recent CPU, memory, and network charts help you follow changes while watching. Capped inventories are clearly marked, and search and sorting apply only to the captured rows—not every process on the server.
- **Keep remote and desktop readings distinct:** Each remote view identifies its SSH host separately from the desktop and bigbud views. Monitoring requires a connected, verified saved workspace, and connection and freshness checks prevent old remote samples from being presented as current. Unsupported remote operating systems and unavailable readings are reported rather than guessed; the monitor does not change files or control server processes.

### More Control Over Desktop Computer Use

- **Keep desktop work in the background where supported:** When desktop computer use is enabled, **Background** is now the default interaction mode. Choose **Foreground** in Settings → AI → Computer Use when the task needs visible desktop interaction. Background actions are refused when the runtime cannot deliver them without taking focus; bigbud does not silently switch to foreground input.
- **Keep automation on the intended window:** Each chat keeps its own temporary window target instead of following whichever app happens to have focus. An expired, missing, ambiguous, or resized target requires a fresh selection or capture rather than sending input to an uncertain window.
- **Avoid unexpected app switches:** Background app selection does not activate the app, and actions that would open a browser or system permission prompt are refused in that mode. Background app launching is supported on macOS; on Windows and Linux, open the app yourself before selecting it.
- **Get clearer runtime readiness checks:** Updated the default Cua Driver to 0.38.0 and added compatibility checks for installed runtimes, with clearer setup and diagnostic failures. Desktop control still requires explicit enablement and operating-system permissions, with **Full access** required for input-changing actions.
- These changes are implemented, but live background-automation checks and full packaged-app checks across macOS, Windows, and Linux are still outstanding. Additional supervised controls and app restrictions remain hidden and are not presented as released capabilities.

### Meta Muse Integration

- **Work with Meta Muse directly in bigbud:** Added an opt-in Muse Code provider with model discovery, native approval and question handling, usage information, and retained-session recovery. It is off by default and uses your installed Muse CLI and its native browser sign-in.
- **Choose Muse models with clearer information:** Pick from the models Muse reports. Contributor models are labeled **content may be used for training**, so you can see the disclosure before selecting one rather than having it chosen silently.
- **Keep Muse's access limits explicit:** Muse currently supports **Auto-accept edits** only: workspace edits can apply automatically, while shell commands and restricted actions use native approval. Approval required, Full access, and Plan mode are not supported. Opt-in is available on macOS, Windows, and Linux, but live Windows and Linux qualification is still outstanding.

### Edit Files Without Leaving bigbud

- **Make changes right where you read:** Open an existing text file in the Files panel and choose **Edit file** to update code, Markdown, or plain text, then switch back to preview. Editing supports local workspaces and remote workspaces connected through the bigbud remote agent; Direct SSH remains read-only. Only fully loaded files up to 512 KiB can be edited.
- **Save as you go:** Changes save automatically after a short pause, with visible saving, saved, and failure feedback. Your draft stays available when you navigate between files, and Markdown previews reflect your edits without opening another editor.
- **Resolve changes without losing your draft:** If a file changes on disk, saving pauses for you to check the latest version. Failed saves retain your draft with **Check disk** and **Retry save** controls; discarding a conflicting draft requires a fresh read and confirmation. Unsaved drafts are held in memory, not backed up across app reloads.

### Easier Copilot Setup and Management

- **Set up Copilot without a separate manual runtime installation:** bigbud reuses a working Copilot installation and offers a managed installation when one is needed, with download progress, cancellation, and retry controls.
- **Manage Copilot without deleting your work:** Inspect, update, or uninstall bigbud-managed runtime files from provider settings. Chats, authentication, settings, and external installations are preserved, and uninstall waits for active Copilot work to stop.
- **A leaner desktop app:** Removed redundant bundled Copilot runtime components while preserving working installations.

### Cite the Exact Part of a Conversation

- **Point your agent at the words you mean:** Select text in your message or an assistant reply, then choose **Cite** to attach that exact passage to your next message without copying the whole exchange.
- **Keep several references together:** Citations appear as separate, removable chips in the composer and stay with saved drafts and sent messages, including after switching chats. Clicking a sent citation returns to its source and highlights the original passage when it is still available.
- **Refer directly to an agent's question:** Cite question headings, prompts, or answer options, including while composing a structured answer. Quotes are preserved through submission, and changed or unavailable sources are not highlighted as if they still matched.

### A Clearer View of Your AI Usage

- **See the essentials at a glance:** A redesigned overview brings total tokens, your top provider and model, and your activity streak to the Usage page and side panel. A full bigbud loader handles first load; refreshes keep your numbers visible, with shared explanations distinguishing estimates from provider reports.
- **Understand a busy hour, day, or month:** Select an Activity bar to inspect its usage share, rank, turns, tokens per turn, reporting source, and leading provider and model. Arrow keys move between periods; Escape restores the token-type breakdown. Empty periods stay on the timeline instead of being skipped or showing misleading source warnings.
- **Compare providers and models over time:** Switch between **Trend** gradient area charts and **Split** donut charts to see changing usage or each provider's and model's share. Older servers without period-by-period breakdowns keep the supported Split view.

### More Dependable Follow-Ups and Supporting Agents

- **Send queued follow-ups more safely:** **Send now** rechecks the messages, settings, and turn you saw before acting, protecting newer work from delayed requests. Queue decisions survive lost responses without duplicating messages, and a missing-reservation fix prevents compatible follow-ups from being incorrectly rejected.
- **Keep helpers with the right work:** Supporting-agent updates stay with their launching turn, and late events no longer restore removed entries. Codex correctly distinguishes its main session from helpers, so child completion, failure, or interruption neither leaves the parent stuck working nor prematurely finishes its response.
- **Keep control and unanswered questions visible:** Stop remains available until the active turn actually ends, including through intermediate commentary. Independent amber question bubbles identify every chat awaiting an answer, including unloaded chats, and clear as each request resolves.

### Terminals That Recover Without Starting Over

- **Recover without restarting the shell:** Terminals reattach to running processes when earlier output is no longer retained, request a redraw where supported, and explain missing history without promising full scrollback restoration. A crashed view can also reload independently without restarting the shell or taking down chat.
- **Close and restart with fewer surprises:** Improved ownership and shutdown checks prevent overlapping replacements and preserve failure details and history when an exit cannot be confirmed. Retained data from the retired experimental backend remains compatible without introducing a new default backend.
- **Put the terminal away without stopping it:** **Minimize terminal** returns to Chat while keeping the session available. Rename and expand controls have clearer icons, and advanced rendering settings sit below everyday interaction options.
- **Recognize running tools more easily:** Terminal and sidebar indicators recognize Muse launchers and the terminal-only herdr identity, with reduced-motion support. Terminal-only tools do not become selectable chat providers.
- **Keep additional recovery opt-in:** The recovery mirror handles emoji output and unanswered terminal queries more reliably. It remains off by default and does not promise complete screen restoration.

### More Reliable Codex, OpenCode, and CLIProxy Sessions

- **Rewind Codex more carefully:** Rewind uses exact native turn boundaries, with stricter checks before changing history or files and explicit handling when the outcome is uncertain, rather than relying on message counts. Updated compatibility and pagination handling also improve recovery with supported Codex versions.
- **Keep OpenCode history and model choices intact:** Recovery retains native sessions and history without replaying the conversation, while isolating unhealthy sessions. Effort updates preserve the correct provider identity, and compatibility changes cover OpenCode 2.2.0 and later 2.2.5 policy handling without rewriting compatible thread-tool setup.
- **Use CLIProxy with clearer choices and update guidance:** Effort controls follow advertised model capabilities and retain your selection; cleaner GPT names leave model identifiers unchanged. Dismissible notices recommend CLIProxyAPI 8.0.51, distinguish connected-server and installed-binary versions, and leave older versions usable. Updates remain manual.
- **Find provider controls more easily:** Provider settings now separate **Configuration** from **Visibility**, with clearer descriptions of connections, models, and which providers appear. Removed the misleading live-session management entry point without changing session recovery.

### Search Your Way in the Built-In Browser

- **Choose your preferred search engine:** Pick DuckDuckGo, Google, Brave Search, Bing, or Startpage in Settings → General → Browser, alongside your preserved default agent-browser preference. DuckDuckGo is the new search default; your choice applies to address-bar queries and **Search the web** on selected text.
- **Find pages faster as you type:** The address bar offers search, direct-address, and browsing-history suggestions with keyboard and pointer selection. Suggestions are assembled locally; your unfinished query is not sent to a search-suggestion service.
- **Recognize destinations more easily:** Pages and history suggestions can show learned site icons, with a globe fallback when an icon is unavailable.

### More Reliable Remote Workspaces

- **Keep OpenCode V2's remote work on its selected target:** Added a guarded path for a local shared native service to use bigbud's remote-workspace tools. Native local file, shell, plugin, and helper-agent tools are denied for that remote session instead of acting on your local machine. Live VPS qualification of this path is still outstanding.
- **Find and open files on the right machine:** Search and previews preserve the worktree folder and its local or remote destination. Remote-agent filename search uses case-insensitive matching and path-aware ranking before limiting results, while respecting workspace boundaries and avoiding discovered links.
- **Recover temporary file-loading failures more clearly:** Remote browsing and search coordinate retries within a 30-second window, retain cached content, and provide actionable guidance instead of retrying indefinitely.
- **Recognize remote locations consistently:** Remote projects are now called **remote workspaces** across navigation, search, settings, and setup. Existing connections, saved expansion preferences, and local project terminology are preserved.

### Smoother Desktop Navigation and Feedback

- **Navigate without losing your context:** New chat and Cmd/Ctrl+N preserve your project and worktree; the Chats action and Cmd/Ctrl+Alt+N use the built-in Chats location. Terminal-focused shortcuts stay unchanged. The desktop sidebar toggle remains beside native window controls across pages, with zoom-aware header spacing on macOS.
- **Read and dismiss notifications more comfortably:** Banners and toasts use consistent 14px text across desktop and mobile, including descriptions, guidance, and action buttons, while preserving status colors and emphasis. Toasts keep equal widths, scrollable messages, accessible actions, and reliable keyboard focus without accidental swipe dismissal. Hidden-chat notices do not occupy visible slots, and dismiss-all protects newly arriving notices. Confirmed title and summary failures offer retry; unconfirmed generation notices stay out of the way.
- **Follow activity with less visual noise:** A liquid working indicator respects reduced motion and pauses when hidden or off-screen, settling green where appropriate. Layouts use **Chat**, **Chat x terminal**, and **Terminal** labels, with more consistent activity headings and icons, tighter thinking sections, and simpler gauge endpoints that preserve precise live readings.
- **Use familiar controls across devices:** Process sorting and mobile theme selection now use the app's shared dropdowns, with keyboard selection and cancellation. Changing a process sort preserves your search and sort direction, and mobile's **System**, **Light**, and **Dark** theme choices remain remembered.

### More Predictable Startup and Cleanup

- **Reconnect to the replacement desktop backend:** Each reconnect waits for backend readiness and uses its current address and authentication, avoiding repeated attempts against an old endpoint during restart. Cancelling or replacing the connection can interrupt that wait.
- **Leave fewer provider processes behind:** Provider startup and shutdown now track owned child processes more carefully. After a backend crash, startup can clean up verified orphaned processes while leaving processes with uncertain identity alone, and desktop shutdown gives cleanup more time to finish.

### Retired Integrations Without Deleting Your History

- **Keep old KiloCode chats readable:** The KiloCode integration has been removed. Retained chats, session records, preferences, events, and usage remain readable, but KiloCode chats cannot restart or silently switch providers. Start a new chat with an available provider to continue new work.
- **Keep your existing plugin files:** The built-in plugin marketplace, its navigation, installation, update checks, and automatic discovery of marketplace-installed packages have been removed. Existing installed packages and saved marketplace data are not deleted, but bigbud no longer activates them through the retired marketplace.
- **Keep using agents and skills directly:** Direct agent and skill selection remains available in regular chats and orchestration. Historical plugin mentions remain readable but inactive, and old marketplace links return to the home screen without being mistaken for chats.

### Games and Long-Task Reminders

- **Find Lagos Run in Arcade:** Added the browser game about driving a danfo through Lagos traffic and delivering passengers to the shared Games catalog.
- **Keep longer-task reminders varied:** Reminder messages keep rotating even when browser storage is unavailable, and older saved rotation preferences carry forward.

### Visual Replies Right in Chat

- **Ask for a visual answer:** Added a built-in `render_html` tool so supported agents can present dashboards, diagrams, tables, and interactive explanations directly in the conversation instead of returning code to copy elsewhere.
- **Keep visuals feeling at home:** Replies use bigbud's theme colors, fonts, and text sizing by default, and follow light and dark theme changes. Agents favor HTML and CSS, with JavaScript available for interactive details.
- **Return to your visual answers:** Rendered replies stay with the chat when you reload or reopen it. Interactive controls run separately from the app, with external navigation and ordinary resource requests blocked.

## v0.3.1 (25 October, 2026)

### More Reliable Connections and Startup

- **Keep reconnecting without starting over:** bigbud keeps trying when its connection drops, with faster retry triggers when your computer wakes or its network comes back.
- **Recover when another bigbud app holds your local data:** Where a compatible local desktop backend can be verified, startup offers **Stop other backend and retry** instead of leaving you to find it manually. The prompt explains that this interrupts the other backend's active work; unsupported or uncertain cases keep the manual recovery guidance.
- **Stay responsive during local data updates:** Database upgrades and SSH checks no longer block the server's main work. Local data upgrades show progress so you can see that startup is moving forward.
- **Keep other chats responsive during remote Codex setup:** Connecting Codex to a slow or unreachable SSH host no longer freezes the server.
- **Cancel a pending Codex start:** Stopping a session during its connection checks prevents that pending start from launching afterward.
- **Understand why a connection dropped:** The Connection section in Settings → About shows recent connection transitions, with diagnostics that help distinguish a stalled server from a network interruption.

### A More Capable Built-In Browser

- **Use sign-in flows that need a popup:** Supported desktop browser popups now open in separate child windows instead of being forced into the current tab, preserving the connection to the page that opened them.
- **Choose what each site can access:** The desktop browser asks separately before allowing a site's camera, microphone, location, or notifications. Decisions are remembered per site and feature across tabs and popups for the current app session, not permanently.
- **Open blocked pages in your usual browser:** Browser error pages and the web app's embedded-page notice offer **Open in default browser** for web addresses. Sign-in state is not transferred, and a failed open gives guidance to copy the address manually.
- **Move through browser history with your trackpad:** On macOS, a deliberate two-finger horizontal swipe goes back or forward, including normal flicks followed by momentum. Scrollable page content keeps the gesture while it can still scroll in that direction.
- **Browse with fewer repeated interruptions:** Unsupported permission requests are denied quietly, while page-triggered warning dialogs are limited so a site cannot repeatedly interrupt the app.

### A More Powerful, Easier-to-Use Terminal

- **Choose a look that works for you:** Pick from more than 30 built-in terminal color themes, with separate choices for light and dark appearances. The default bigbud theme keeps the familiar look.
- **Find what you need in terminal output:** Search the open terminal or find recent output across terminals from global search, then jump to the matching line. Search covers recent output held in memory, not a permanent terminal archive.
- **Make interactive terminal apps feel smoother:** Improved scrolling, output rendering, and recovery help keep fast-moving terminal sessions easier to follow. You can also tune scrolling, use ligatures, and display inline images where enabled.
- **See terminal colors and characters more faithfully:** Terminals now advertise true-color support, handle joined emoji more accurately, and repair redraw artifacts in changing text and backgrounds. Resizing or changing fonts better preserves the output you were reading.

### A Clearer Chat History

- **Keep the questions you answered:** Completed question-and-answer exchanges remain in chat history, including older messages and after reload. Expand a Question row to see the offered choices, descriptions, and your answer, or copy the complete exchange without opening it.
- **Focus on the conversation first:** Work logs, tool calls, thinking, and past supporting agents now use consistent, collapsed activity sections. Open the details you want, with counts and timestamps where available, while live helper controls remain separate.
- **Keep your place while reviewing activity:** Expanded activity sections remember your choice as you scroll away and back within the same chat, instead of closing when older messages are temporarily unloaded.
- **Inspect commands without relying on hover:** Tool and terminal entries offer an expandable Details section for the full command and other available details.
- **Recognize when your agent needs an answer:** Waiting-for-input status uses a steady amber provider icon rather than an animated working indicator.

### Easier Remote Project Setup

- **Connect using your saved SSH hosts:** Choose a host from the SSH configuration on the computer running bigbud's backend instead of entering its connection details again.
- **Find your project folder visually:** Browse remote folders, filter the list, and spot Git repositories without typing the full path.
- **Trust a new server explicitly:** First-time SSH connections show the server's key type and fingerprint with **Trust and connect** or Cancel. Setup then continues through any required password or key prompt, while changed or revoked host keys remain blocked.
- **Keep connection choices clear:** Choose Direct SSH or the bigbud remote agent independently from where your AI provider runs.
- **Start with a deliberate folder choice:** New remote projects default to Direct SSH while existing projects retain their saved method. Choosing a remote home folder or filesystem root shows a warning about the broad area bigbud would watch, search, and make available to agents.

### Better Control Over Supporting Agents

- **Stop background helpers deliberately:** Thread Stop now includes background helpers on supported providers, with confirmation when their unfinished work would be interrupted.
- **Keep Stop available while helpers work:** You can stop background helpers even after the main agent has finished replying, including after reloading a chat.
- **Follow the right helper chat:** Preserved native child-agent routing so supporting-agent activity stays associated with the correct conversation.
- **Read helper details more comfortably:** Clearer sections organize assignments, results, prompts, and recent steps, with expandable long prompts and easier-to-find Stop controls.

### Annotate and Navigate Files More Easily

- **Comment across several lines in Preview:** Select text across headings, paragraphs, lists, tables, or code blocks, then choose **Annotate selection** without switching to Raw mode. Selections map back to the original Markdown, including formatted text and repeated phrases, so comments carry the correct source lines.
- **Keep the comment dialog close and compact:** The annotation panel opens beside the selected text and stays within view. It shows only the selected line range and a chevron by default; expand the source text or collapse it without losing your comment. The same compact layout works for Markdown previews, raw files, code, and notebooks.
- **Swipe between files you have viewed:** In the desktop app, a two-finger horizontal trackpad swipe steps through file-viewer history. Normal scrolling and editable content keep their gestures, and momentum does not skip through several files at once.
- **Read the file path more comfortably:** The file-viewer header keeps its path centered between the history controls and close button, truncating it only when space is tight.

### More Dependable Follow-Up Messages

- **Each message is delivered once:** Messages you send while an agent is working, including ones with attachments, replies, or a different model, wait in the queue and reach the agent exactly once. They no longer show as sent and queued at the same time.
- **Keep queued instructions in order after an interruption:** Later prompts wait until the interrupted turn's continuation has started, rather than slipping through while its provider session is still opening.
- **Steer only where it really works:** Steer appears for Codex, Pi, and Copilot, which can take new instructions mid-task. Other providers offer Stop & send, so a running task is never stopped without you choosing to.
- **Keep finished work ready for the next step:** Completed plan turns retain their Implement and follow-up actions after reloading the app, rather than appearing unfinished.
- **Reopen Sidecar right away:** After you close Sidecar, you can open a fresh one immediately, without waiting for the old one to finish clearing away.

### Updated Provider Runtimes

- **Stay compatible with current providers:** Updated the bundled Claude, Copilot, and Pi integrations, including Pi 1.4.0, with revised startup and model-discovery handling.
- **Carry supported settings forward safely:** Local Copilot and Pi configuration updates preserve existing preferences, back up changed files, and avoid copying unrelated Copilot sign-in state or replacing custom Pi proxy addresses.
- **Keep Copilot's policy controls intact:** Requests governed by managed policy no longer receive full-access automatic or reusable session approval. Authenticated accounts without selectable live models can use Auto where available.
- **Finish Pi follow-ups more predictably:** Updated Pi's handling of queued prompts, steering, and extension-handled input so the chat waits for the actual work to finish without waiting for a response that will never start.

### Safer OpenCode Profile Sharing and Recovery

- **Keep separate profiles separate:** Independent bigbud profiles can share an OpenCode V2 service without claiming each other's chat history or thread tools. Older setup is preserved, and uncertain ownership is left unchanged.
- **Keep chats tied to the right folder:** Project and worktree locations take precedence over the default chat folder. Changing that default no longer silently redirects an existing native session to a different location.
- **Continue stopped chats with a different model:** Fixed an error that prevented changing models on an inactive OpenCode V2 thread. Existing native history is reused without replaying the transcript, while new branches still receive their starting context.
- **Recover preparation failures more clearly:** Fixed lost request context that could stop turns with “Preparation failed”. Failures before a prompt is sent are now distinguished from uncertain delivery, making safe retries and setup cancellation more predictable without automatically resending uncertain work.
- **Keep compatible saved approvals:** Existing OpenCode approvals no longer block a session when they cannot bypass its current access rules. Conflicting approvals still require your attention, and bigbud does not delete them or silently change your access mode.
- **See actionable setup guidance:** Older services show **Update recommended** with upgrade instructions; services at or above the supported 2.1.4 version no longer show an unactionable qualification warning. Plugin-file conflicts explain why the existing file was preserved, and failed requests provide clearer diagnostics without exposing request contents.
- **Protect retained history during upgrades:** New native sessions use shorter identifiers, and incompatible older identifiers are rejected clearly without rewriting saved bindings or automatically replaying prompts. Chat and settings also make queued setup, cancellation, and retry controls easier to find.

### Open Agent and Skill References Again

- **Inspect the instructions behind a message:** Clicking an agent or skill chip in a sent message opens its source file again, including messages that also contain terminal context.
- **Open the right definition:** When names overlap, bigbud uses the message's recorded source first, then follows the same provider selection rules used to run the instruction, rather than disabling the link just because several files share a name.
- **Follow native OpenCode references safely:** Agents whose native listing omits a file path can now link to a uniquely verified local Markdown definition. bigbud leaves uncertain matches unresolved instead of guessing, and plugin chips continue to open their plugin page.

### More Helpful Usage and Subscription Details

- **Refresh limits when you need them:** Check for updated subscription allowances on demand for supported providers, with clearer loading and retry feedback.
- **See available resets and expiry details:** Where a provider shares this information, the Usage page shows available reset counts and expiration details without suggesting bigbud can redeem or use them for you.
- **Make sense of older usage:** Recovered missing provider and model details where historical records reliably identify them. Usage that cannot be attributed is labeled **Unattributed usage** in charts, summaries, and notes, and remains included in totals.
- **Tell limits apart from accounting notes:** Usage footnotes now have clearer spacing below subscription limits and consistent estimate labels, so they do not read as part of the limits card.

### Smoother Pages, Sidebar, and Settings

- **See loading progress without losing useful data:** Plugins, Scheduled tasks, Usage, and System Monitor use a consistent first-load indicator, reveal usable content as it arrives, and keep previously loaded information visible during refreshes. Failed loads offer clearer recovery guidance instead of an indefinite loading screen.
- **Recognize chat and terminal providers separately:** Thread rows retain the chat provider's status icon and add a separate blue icon for the most recently used running terminal agent. Pull request, status, and automation indicators sit on the right, with existing links and tooltips preserved.
- **Keep settings search out of the way:** Search results close when you select a result or click elsewhere, while preserving your query so matching results return when you focus the search again.
- **Find familiar controls consistently:** AI and Usage icons now match across chat, settings, the sidebar, and panels, and worktree menus have fewer redundant icons.

### Notices That Stay Dismissed

- **Clear notices without repeated interruptions:** Dismissed status banners stay hidden through navigation, page reloads, and reconnects until bigbud's backend restarts.
- **Dismiss context warnings for the current run:** A dismissed context-window warning no longer reappears simply because the conversation grows.

### More Reliable Development Sessions

- **Restart development without stray processes:** Development shutdown and restart clean up provider processes more reliably, and stopping the development command no longer leaves it hanging. Desktop and server rebuilds also trigger the expected development-app restart.
- **Keep provider shutdown bounded:** Improved Cursor and Devin cleanup and provider shutdown time limits so one slow stop does not indefinitely hold up the remaining cleanup.
- **Get more dependable test feedback:** Separated verified unit tests from server integration tests, with guards against unexpected external work, and reduced redundant cleanup-test processing to avoid misleading timeouts on busy machines.
- **Find developer guidance in one place:** Consolidated development and contribution guides under `docs/development/`, alongside clearer documentation for remote access, thread retention, and validation procedures.

### Sleep and Wake Recovery in Progress

- **Recover interrupted work more safely:** Work is underway to recognize responses interrupted by sleep, continue eligible responses, and ask before continuing when a tool's outcome is uncertain.
- **Recover remote results more clearly:** Remote-agent improvements retain completed results longer and distinguish missing output from an unknown outcome. After a successful reconnect, a later connection drop gets a fresh set of immediate retry attempts.
- **Keep approvals waiting for you:** Recovery recognizes when an agent is waiting for your permission or an answer, rather than treating that pause as a stalled response after wake.
- **See when recovery needs your help:** Interrupted older chats can show recovery prompts even when they were not loaded at startup. If a provider appears to continue but then goes quiet without finishing, recovery offers a choice instead of leaving it unresolved indefinitely; a later failed retry can show a fresh notice even if you dismissed the previous one.
- **Protect your next message:** Late results from an earlier turn no longer make recovery treat a newer prompt as finished. Recovery rechecks whether it is still needed after a slow provider call, and older waiting prompts no longer crowd newer interrupted work out of its checks.
- These changes are implemented locally, but manual provider sleep-and-wake checks are still outstanding. They are not yet presented as fully validated release capabilities.

### OpenCode V2 Improvements in Progress

- Expanded native text-generation and helper-agent capabilities, alongside additional recovery safeguards. These capabilities remain behind qualification gates and are not enabled for general use yet.

## v0.3.0 (20 October, 2026)

### Follow Supporting Agents

- **See what your AI’s helpers are doing:** For supported providers, activity cards show helper progress, status, and expandable details directly in your chat.
- **Understand who’s doing what:** Related agents are grouped where supported to make their working relationships easier to follow.
- **Follow work across chats:** Open linked child chats and see whether delegated work is running, idle, failed, or unavailable, so you can follow the wider task.
- **Know where an instruction came from:** Messages from other chats, assignments, handoffs, and automated follow-ups show their source, with links back to verified source conversations.

![Subagent activity in a chat](https://assets.bigbud.app/content/subagents.jpeg)

### New Desktop System Monitor

- **See what’s keeping your computer busy:** Check CPU, memory, storage, and network activity without leaving the desktop app. Open the compact System panel for a quick glance, or the full System Monitor for more detail.
- **Check bigbud’s own resource use:** Switch to the separate **bigbud** tab to see CPU, memory, and I/O used by bigbud’s desktop app, backend, and registered native services.

![System Monitor showing computer resource usage](https://assets.bigbud.app/content/system%20monitor.png)

![System Monitor showing bigbud resource usage](https://assets.bigbud.app/content/system%20monitor%20bigbud.png)

- **Find resource-heavy processes faster:** Search running processes by name or status, sort them by CPU or memory use, and inspect individual process details.
- **Choose the details that matter to you:** Show or hide monitoring widgets and extra information, including temperature readings where supported. Your preferences are remembered between visits.
- **Give bigbud more context when your computer feels slow:** In the desktop app, your agent can read current system-resource information to help investigate, without changing anything on your computer. Missing readings are clearly marked as unavailable.

### Subscription Limits Across Supported Providers

- **See how much allowance remains:** The Usage page shows available limits, reset times, and extra-usage details for supported providers, including model-specific windows when reported.

![Subscription limits in the Usage page](https://assets.bigbud.app/content/Subscription%20limits.png)

### Clearer Usage Reporting

- **Keep a more complete usage history:** Usage totals are retained across restarts, and later provider reports can update earlier figures without counting the same usage twice.
- **Know when a number is an estimate:** When a provider doesn’t report usage for a turn, bigbud can estimate it from the saved conversation text. Estimates and mixed totals are labeled clearly and disclosed as approximate, not billing records.

### Safer Git Sync and Worktree Management

- **Work in separate worktrees:** Find and switch to existing local worktrees or create one from the chat toolbar. bigbud verifies a worktree before switching and only removes a clean, unused worktree, leaving its branch intact.
- **Sync the right changes safely:** The Git panel offers Pull, Push, or Fetch based on your branch status, then rechecks the latest state before acting. If your branch has diverged or local changes make syncing unsafe, bigbud explains why and won’t merge or rebase automatically.
- **Ask your agent for help with a blocked sync:** Prepare an editable troubleshooting prompt, review it in chat, and decide whether to send it. Your existing draft stays intact.

### A More Capable, Reliable Terminal

- **Keep several shells handy:** Open, rename, switch between, and split terminals within a chat. Choose a chat-only, terminal-only, or split layout.
- **Make the terminal feel right:** Choose its font and size, and set GPU rendering to Auto, On, or Off. If WebGL is unavailable or fails, bigbud safely falls back without restarting the running process.
- **Choose a WSL target for new terminals:** On supported Windows setups, select a WSL distribution for new manual terminals without changing the chat’s project workspace.
- **Recover terminal work more predictably:** Improved startup, session ownership, and output recovery help keep terminal input and history reliable across reconnects.

### Connect bigbud to Your OpenCode V2 Service

- **Use the OpenCode you already run:** bigbud connects to your running OpenCode 2 service on macOS with Apple silicon, so there’s no second sign-in. bigbud never starts, stops, or reconfigures that service.
- **Approve once, clearly:** A one-time **Trust native service execution** acknowledgement explains what bigbud may do through your OpenCode service before anything runs.
- **Let your agent work with your chats:** bigbud automatically sets up its thread tools so the agent can create a chat, send it a message, check its status, list chats, and rename them. Setup checks each project location and tells you when something needs attention.
- **Stop and keep going:** Fixed an issue where, after a turn ended, OpenCode chats could refuse new messages with “prior physical admission remains owned”. bigbud now explains which step is still settling.
- **Know what you’re running:** OpenCode releases bigbud hasn’t yet fully qualified still work, but show an amber notice so you know.
- **No more clashing backends:** If a second bigbud backend tries to use the same data folder, it now refuses to start. Its message names the backend already running, so two backends never write to the same history.
- **Not yet supported:** Native OpenCode execution on Windows or Linux, free-tier models that return HTTP 403, and images larger than 10 MiB.

### More Reliable Replies and Notifications

- **Keep the beginning of your reply:** Fixed an issue that could make the opening text of an assistant’s response disappear while the rest was arriving.
- **Go straight back to the finished work:** Clicking a task-completion notification now opens its chat in the right app window or browser tab.

### Easier-to-Read Chat Tables

- **Read wide tables without squeezing the columns:** Scroll tables horizontally within your chat to see the information that would otherwise be cut off.
- **Give larger tables more room:** Open an expanded view when you want to read a table more comfortably.
- **Take tables with you:** Copy a table as Markdown to reuse in your notes or documents.
- **Enjoy steadier scrolling on desktop:** Fixed a flicker that could appear when scrolling expanded chat tables in the desktop app.

### Everyday Interface Improvements

- **Scroll your sidebar as one list:** New chat and Search now move with the rest of the navigation instead of staying fixed at the top.
- **Dismiss notifications more easily:** Notification close buttons are now available to accessibility tools.
- **Scan paths and settings more comfortably:** File names, version labels, and other interface details use lighter, more consistent text, alongside refined styling for cards and dialogs.
- **A simpler browser toolbar:** Removed unfinished bookmark controls from the built-in browser.

## v0.2.300 (24 September, 2026)

### Games in bigbud.app

- **Make the wait part of the fun:** Meet a hand-picked collection of twelve free browser games—from quick puzzles and familiar classics to creative and strategy games—chosen to keep your mind engaged while bigbud works on the longer task. ![Games in bigbud.app](https://assets.bigbud.app/content/bigbud.app%20games.png)
- When an AI agent has been working in your chat for more than ten minutes, bigbud offers a one-time nudge to explore Games without interrupting the work.
- **Curious about the research?** A review of action-game studies explored possible links with attention and other thinking skills. It looks at a specific game genre, so it is not a promise that every game improves your abilities. [Read the meta-analysis](https://doi.org/10.1037/bul0000130).

### More Reliable Terminal and Provider Updates

- **See which AI harness is active in each local terminal:** Tabs keep its label up to date when work reconnects or switches tools.
- **Get the full reply:** Fixed an issue that could leave responses from some providers unfinished.

### Safer Thread Retention and Deletion

- **Choose what “old” means:** Set cleanup by when a chat was created or last used, and review what will be removed before you confirm.
- **Keep important work safe:** Pinned chats are protected, and files shared with other work are less likely to be removed by cleanup.
- **Pick up safely after an interruption:** Cleanup now gives clearer progress and can recover more reliably if it stops partway through.

### Search Older Conversations

- **Find the message you remember:** Search across past chats, even when they are not open.
- **Jump right to the moment:** Open a result at the matching message, including older parts of a conversation.

### Desktop Release Improvements

- **More reliable desktop releases:** Updated packaging to reduce build failures and keep unnecessary files out of the final app.

### Customizable Sidebar

- **Make the sidebar yours:** Hide, restore, and rearrange items—including Pinned, Chats, local and remote Projects, Plugins, Scheduled, Games, and Usage—from the right-click menu or by dragging them. Your choices are saved across restarts, while New chat and Search stay in place. ![Sidebar reorder menu](https://assets.bigbud.app/content/reorder%20menu.png)
- **Keep your layout easy to scan:** Sidebar items stay visually grouped as you move them, and you can reset their order whenever you want.
- **Show Plugins when Git is installed:** Plugins stays hidden when Git is unavailable on your computer. If you try to show it, bigbud explains that Git is needed and links to installation guidance.

## v0.2.210 (22 September, 2026)

### Automatic Remote-Agent Updates

- New remote connections now refresh the configured release, select the latest verified compatible agent, prepare it when needed, and wait for health confirmation before using it.
- Preserved each connection's selected runtime across reconnects and retries, preventing stale update selection, silent downgrades, or moving existing work onto a different runtime.
- Added durable update history with requested versions, actionable failure details, signed artifact verification, and an amber warning when a healthy older agent is used as a fallback.
- Kept Direct SSH explicit and independent from managed-agent installation, updates, and recovery.

### Safer Remote Workspace Recovery

- Recovered remote-agent capacity by recognizing legitimate legacy files, reclaiming only verified unowned stale payloads, and leaving uncertain installations unchanged.
- Improved remote workspace watchers and file-preview refreshes so local and remote changes reconcile more reliably after reconnects or missed updates.
- Preserved the verified agent identity shown for an active connection and improved setup, connection, and fallback messages so the next recovery step is clear.
- Ensured remote MCP bridges launched from Electron use the correct Node runtime instead of inheriting desktop-shell arguments.

### More Reliable Desktop Startup

- Packaged macOS and Linux builds now create and verify the backend `node_modules` link before signing or sealing the application.
- Packaged macOS startup validates the signed module layout without modifying the app bundle at runtime; Windows retains its junction-and-copy fallback.
- Added a specific recovery diagnostic for incomplete or damaged backend modules, directing users to reinstall bigbud when the local installation cannot start.

### Provider and Orchestration Recovery

- Desktop orchestration events now drain in contiguous, bounded batches, reducing acknowledgement overhead while preserving ordering and replay safety.
- Stabilized MCP invocation identity across orchestration and remote-workspace bridges so concurrent requests, retries, and reconnects do not cross wires or lose cleanup state.
- Strengthened provider turn lifecycle handling across Codex, Claude, Cursor, Devin, and OpenCode, including idle cleanup, session stamping, attachment routing, and remote execution recovery.
- OpenCode requests now use bounded deadlines and can recover final output when the provider becomes idle; duplicate settlement is prevented and unrecoverable finalization now fails explicitly.
- WebSocket subscriptions retry with resettable, capped backoff, and listener failures remain recoverable instead of permanently stopping delivery.

## v0.2.210 (22 September, 2026)

### Automatic Remote-Agent Updates

- New remote connections now refresh the configured release, select the latest verified compatible agent, prepare it when needed, and wait for health confirmation before using it.
- Preserved each connection's selected runtime across reconnects and retries, preventing stale update selection, silent downgrades, or moving existing work onto a different runtime.
- Added durable update history with requested versions, actionable failure details, signed artifact verification, and an amber warning when a healthy older agent is used as a fallback.
- Kept Direct SSH explicit and independent from managed-agent installation, updates, and recovery.

### Safer Remote Workspace Recovery

- Recovered remote-agent capacity by recognizing legitimate legacy files, reclaiming only verified unowned stale payloads, and leaving uncertain installations unchanged.
- Improved remote workspace watchers and file-preview refreshes so local and remote changes reconcile more reliably after reconnects or missed updates.
- Preserved the verified agent identity shown for an active connection and improved setup, connection, and fallback messages so the next recovery step is clear.
- Ensured remote MCP bridges launched from Electron use the correct Node runtime instead of inheriting desktop-shell arguments.

### More Reliable Desktop Startup

- Packaged macOS and Linux builds now create and verify the backend `node_modules` link before signing or sealing the application.
- Packaged macOS startup validates the signed module layout without modifying the app bundle at runtime; Windows retains its junction-and-copy fallback.
- Added a specific recovery diagnostic for incomplete or damaged backend modules, directing users to reinstall bigbud when the local installation cannot start.

### Provider and Orchestration Recovery

- Desktop orchestration events now drain in contiguous, bounded batches, reducing acknowledgement overhead while preserving ordering and replay safety.
- Stabilized MCP invocation identity across orchestration and remote-workspace bridges so concurrent requests, retries, and reconnects do not cross wires or lose cleanup state.
- Strengthened provider turn lifecycle handling across Codex, Claude, Cursor, Devin, and OpenCode, including idle cleanup, session stamping, attachment routing, and remote execution recovery.
- OpenCode requests now use bounded deadlines and can recover final output when the provider becomes idle; duplicate settlement is prevented and unrecoverable finalization now fails explicitly.
- WebSocket subscriptions retry with resettable, capped backoff, and listener failures remain recoverable instead of permanently stopping delivery.

## v0.2.209 (15 September, 2026)

### Reliable Prompt Delivery

- Follow-up messages sent while a provider is still working now wait in a bounded queue instead of being reported as failed, then continue automatically when the active turn is ready.
- Preserved attachments, replies, title context, bootstrap details, proposed plans, model choices, runtime settings, and interaction settings through queue admission, persistence, replay, and delivery.
- Added explicit queue-full and not-queueable errors, safe retry deduplication, and rules that keep metadata-bearing prompts separate when combining them would be unsafe.
- Web and mobile send flows now share the same admission path and show when a prompt is queued.

### More Resilient Remote Workspaces

- Added a per-project choice between the managed bigbud remote agent and Direct SSH, with verification before saving and no remote-agent install or connection attempt for Direct SSH.
- Hardened remote-agent installation, updates, reconnects, SSH execution, PTY handling, Git operations, and workspace-runtime routing across supported remote targets.
- Direct SSH now follows the selected route without silent switching or replay after an ambiguous result, while managed-agent sessions retain their durable reconnect behavior.

### Floating Assistant Screenshots

- Added **Add screenshot to chat** to the mascot menu, so you can show bigbud what you’re looking at—even outside the bigbud app—and get help with it.
- Added retry and discard recovery to help keep screenshots from getting lost when permissions, reloads, or interrupted sends get in the way.

### Clearer Workspace Recovery

- Improved remote-project setup copy, focus states, SSH-key connection feedback, target verification errors, and provider capability routing so recovery actions describe the route that actually failed.
- Preserved accepted prompt metadata and actionable errors across WebSocket bootstrap, provider admission, remote execution, and reconnect transitions.

### Safer Remote Bridge and Codex Startup

- Fixed remote bridge notifications so roots, cancellation, and future notification messages never produce invalid JSON-RPC responses or invoke tools, keeping the connection usable for later requests and preserving request IDs.
- Added protocol and failure-boundary coverage for framed, fragmented, and coalesced messages, transport and HTTP failures, authentication errors, and invocation-state cleanup.
- Remote Codex sessions now wait for explicit bridge readiness, isolate start/resume/fallback attempts, prioritize real startup failures over cached tool data, enforce bounded deadlines, and clean up when a process stops or is replaced.

### Markdown Preview Navigation

- Preserved the corresponding reading position when switching Markdown files between Raw and Preview modes, including content whose rendered layout changes because of frontmatter, lists, tables, code, images, or delayed loading.

### Memory Review Reliability

- Repaired memory-review leases left behind by older database schemas so qualifying background reviews can recover reliably after an upgrade.
- Deduplicated streamed and final provider responses, including multipart and replayed updates, so each background memory-review result appears once and remains ordered across providers.

### Mobile and Chat Experience

- Fixed mobile chat horizontal overflow caused by long messages, tool output, and composer content.
- Added mobile queued-prompt feedback and aligned existing-thread sends with the shared delivery path.
- Migrated working-status shimmer effects to Tailwind animations, removed duplicate keyframe CSS, and kept status labels consistent across chat and sidebar surfaces.
- Kept app theme changes in the renderer so bigbud's Electron preference no longer changes the color scheme of external browser guests.

## v0.2.208 (13 September, 2026)

### More Reliable Orchestration

- Hardened command processing, command receipts, thread identity, deletion fences, project-deletion ownership, projection failures, storage failures, and queued-prompt recovery so retries and restarts do not duplicate work or lose ownership.
- Added safer orchestration startup and WebSocket recovery, including bounded replay, clearer dispatch errors, mobile delivery improvements, server health handling, and protection against stale or conflicting thread state.
- Protected draft threads from server-owned, archived, deleted, or concurrently materialized thread IDs, and repaired ownership across reconnects, retries, project switches, and concurrent actions.
- Chat and shell sends now distinguish accepted, rejected, and unknown outcomes, preserving user input when delivery cannot be confirmed.

### Desktop Event Delivery

- Added a packaged Rust Desktop Delivery Supervisor for ordered, bounded event batches, application acknowledgements, consumer generations, restart recovery, and reconnect reattachment.
- Added lifecycle diagnostics for degraded or incompatible supervisor states and a fenced TypeScript fallback that cannot deliver concurrently with the supervisor.
- Added supervisor protocol fixtures, packaging, signing, SBOM, artifact verification, and CI smoke-test coverage.

### Remote Workspace and Agent Reliability

- Hardened remote-agent startup, reconnects, PTY handling, workspace watches, journal recovery, path resolution, and backend readiness across local and remote execution targets, including durable remote-project restart requests and authentication continuation.
- Added explicit execution-target capability checks and safer routing for supported local provider runtimes using remote workspaces.
- Added remote-workspace ACP bridges for Cursor and Devin, while keeping provider availability bounded by each provider's declared capabilities.
- Improved remote workspace protocol framing, release packaging, native binaries, and artifact verification for supported platforms.

### Provider Discovery and Session Improvements

- Made provider effort capabilities authoritative, persistently cached verified effort metadata, and validated provider-specific model, reasoning-effort, and execution-target selections before starting work.
- Improved provider availability checks, model catalog loading, deferred model-picker rendering, and remote-workspace messaging without treating unavailable discovery data as a healthy runtime.
- Hardened Claude MCP/session handling and ACP integrations, including safer startup behavior, more predictable provider routing and lifecycle failures, and recovery that avoids unnecessary session restarts when no model is explicitly selected.

### Desktop and Release Reliability

- Hardened desktop backend startup and shutdown, native path resolution, and packaged Rust sidecars. Release builds now verify macOS signatures and notarization, optional Windows signing, and Linux artifact contents.
- Added clearer runtime readiness and connection state handling for desktop, mobile, and WebSocket clients, with safer recovery when services restart or become temporarily unavailable.
- Updated CI and release workflows, Rust protocol support, and packaging checks for the expanded runtime and remote-agent surface.

### Chat and Workspace UX

- Improved send-turn handling for chat, shell, automation, orchestra, side chat, and compact chat flows, including safer pending-input and failure recovery.
- Preserved pending sends when remote recovery creates a replacement thread, preventing confirmed user input from being stranded during reconnects.
- Refined provider model selection, sidebar project and thread actions, archived-thread collision navigation and highlighting, Git controls, and mascot state feedback.
- Improved state transitions for new threads, persisted drafts, startup restoration, project ordering, and archived-thread collisions, including ownership checks before reusing a thread ID.
- Unified the chat activity area for provider states: reconnecting now takes priority, compaction appears as an amber `Compacting...` status, and the duplicate compaction label was removed from the composer.

### Mobile Web Redesign

- Redesigned the mobile web experience around a conversation-first workspace with clearer navigation between chats, projects, files, and settings.
- Added mobile-friendly composer, drawer, thread, and recovery interactions for reconnects, retries, and pending sends.
- Preserved drafts and in-progress user input across navigation, reconnects, and delivery failures so work is not unexpectedly lost.
- Added mobile browser lifecycle and visual-parity coverage for the redesigned experience.
- Filtered deleted projects and threads from mobile recents and project lists, placed Recents before Projects, and fixed the launch-page New chat action so it opens a valid draft like the header shortcut.

### Mobile Remote Pairing

- Simplified mobile pairing around one discovered backend, with hosted, local, and custom mobile URL choices that preserve existing preferences while adapting to development and remote environments.
- Added live mobile-web discovery and pairing-state handling so generated links remain usable when the backend or development listener changes.

### Retention Recovery

- Repaired retention-policy migrations across older database schemas and made table rebuilding preserve dependent indexes, triggers, and child data during upgrades.
- Hardened interrupted retention runs so preparing or purging work is safely deferred and resumed, terminal item outcomes are preserved, and execution failures are visible in server diagnostics and user feedback.

### Clearer Activity Status

- Added animated status shimmer treatment for working, reconnecting, and compacting states, with warning colors, reduced-motion support, and a concise `Compacting` label.

### Development Workflow

- Coordinated desktop, web, server, and mobile development instances through shared discovery and reservations, letting the mobile listener claim an available port atomically instead of relying on stale preflight checks.
- Added lifecycle, collision, routing, and publication coverage for the development registries and listeners.

### Persistent Memory Recovery

- Fixed background memory reviews failing before they could start, allowing qualifying conversations to update saved preferences and project decisions again.
- Kept memory reviews separate from active chats, protected their source threads while changes are saved, and added bounded retries that preserve progress across restarts.
- Counted saved user messages when scheduling reviews so loaded history does not reset progress, and added clearer feedback for updated, unchanged, rejected, and failed reviews.
- After foreground work settles, qualifying chats can show a secondary `Reviewing memory` status without interrupting provider work, compaction, approvals, or reconnects; completion toasts remain independent.

## v0.2.207 (7 September, 2026)

### More Reliable Remote-Agent Setup

- Made remote-agent installation and upgrades recover from temporary network failures with bounded retries and timeouts, while cancellation stops pending work without leaving a partially activated installation.
- Protected downloads with strict redirect rules, trusted release signatures, exact size checks, and SHA-256 verification before making changes on the remote computer.
- Reused successfully loaded release information between agent health checks and installation, avoiding duplicate requests during setup.

### Provider Availability

- Extended the shared availability-probe deadline to 30 seconds for every supported provider, preventing slower healthy CLIs and model discovery from being reported as unavailable.
- OpenCode and KiloCode startup checks and model-catalog refreshes now reuse the same coordinated timeout policy instead of maintaining a separate provider-specific deadline.

### Terminal and Workspace Navigation

- Added `Cmd/Ctrl+L` keyboard navigation that focuses the active chat composer in the main window, Floating Assistant, or side chat, while focusing and selecting the browser URL when the in-app browser has focus. The browser does not take over the shortcut just because it is open, and terminal `Ctrl+L` clearing remains unchanged.
- `Shift+Enter` now inserts exactly one new line in the terminal without interfering with IME composition, plain Enter, modified shortcuts, navigation, deletion, or terminal clearing.
- Terminal file links now normalize POSIX, Windows, UNC, relative, and dot-segment paths; preserve line and column positions; verify whether targets are files or directories; and open supported HTML, image, and PDF files in browser previews.
- Terminal links activate only with an exact `Cmd` primary single-click on macOS or `Ctrl` primary single-click on Windows/Linux. Extra modifiers, double clicks, and middle or secondary clicks no longer trigger navigation.
- Remote terminal links remain bound to their originating execution target and active workspace. Paths outside the remote workspace, and missing or inaccessible targets, are rejected before filesystem access or panel changes, while local external paths continue opening safely in Files.
- Added **Open Terminal** to Quick actions and a header control for switching between split, terminal-only, and chat-only views, while keeping `Cmd/Ctrl+J` available for the bottom terminal.

### CLIProxyAPI Diagnostics and Lifecycle

- Replaced free-form CLIProxyAPI availability and activation failures with structured diagnostic codes, classifications, and recovery actions exposed through provider snapshots and WebSocket errors.
- Distinguished service configuration, direct-process conflicts, startup failures, closed lifecycles, and reused processes during CLIProxyAPI activation while retaining provider state when refreshes fail.
- Scoped concurrent CLIProxyAPI catalog inspections to normalized configuration and credential identities so unrelated credentials do not share in-flight requests.

### Claude Usage Limits

- Added a view of remaining Claude subscription allowance to the Usage page, including five-hour and weekly limits, model-specific limits, reset times, and extra-usage details when Claude exposes them.
- Kept limit checks on the existing provider refresh cycle and preserved the last successful values when a later check cannot complete, while keeping historical token totals unchanged.

### Cursor ACP Compatibility

- Cursor questions and plans now use the documented response format, with answers, skips, and cancellations handled cleanly—even when a session stops midway.
- Cursor option IDs now travel safely from the provider to the UI and back, while older options still work and duplicate labels can be selected independently on web and mobile.
- Cursor model discovery is more dependable: successful status checks are no longer blocked by version or channel checks, configured endpoints are normalized, and extension handling is easier to maintain.

### Codex Model Discovery and Selection

- Added live Codex model catalogs with advertised reasoning efforts and fast-mode capabilities, while keeping configured custom models available without claiming unverified capabilities.
- Validated explicit Codex models and dynamic reasoning efforts before session and turn requests, preserved selections across turns, and applied model defaults when switching models or starting sessions.
- Preserved custom-model fast mode for Codex CLI handoffs and Git text generation, and separated model parsing and selection logic for focused regression coverage.

### Conversation Timeline Reliability

- Fixed question choices with duplicate labels or descriptions so each option keeps its stable provider identity during rendering, while preserving compatibility with older options that do not include IDs.

### Consistent Status Feedback

- Unified usage, provider, context-window, thread-error, and sidebar banners around one reusable status component with consistent variants, icons, actions, and dismissal behavior.

### OpenCode Agent Discovery

- Fixed project OpenCode agents taking precedence over global agents with the same name, so project-specific instructions are selected reliably.

### Project Ordering

- Fixed projects loaded through **Load more** so they can be reordered alongside projects that were already visible.

### Recovery Reliability

- Prevented cleanup recovery from overwhelming the backend and triggering health timeouts or repeated app reconnects.
- Restored older recovery data safely when records reference threads that no longer exist.

## v0.2.206 (31 August, 2026)

### Broader Remote Workspace Providers

- Enabled Cursor, Devin, CLI proxy, and existing providers on remote workspaces only when their capabilities check out.
- Bridged ACP, MCP, filesystem, terminal, and PTY for local runtimes on remote workspaces.

### More Reliable Delivery Across Reconnects

- Kept chat, sidebar, compact chat, and connection recovery aligned across retries and thread collisions.
- Reconnected WebSocket only after three failed heartbeats, ignoring delayed probes while events still arrive.
- Restored a verified baseline when replay is too large or missing, then resumed delivery instead of falling back.
- Showed a restoring-state notice during baseline recovery.
- Added a supervised desktop delivery sidecar with acknowledged, ordered replay after reconnects.
- Made command dispatch restart-safe with ordered WebSocket replay and controlled fallback.

### Remote Workspace Reliability and Agent Upgrades

- Added remote-agent identity checks and an upgrade flow that shows current vs target versions, including missing vs outdated.
- Made install and activation transactional, with recovery that restores the previous agent or removes an incomplete candidate.
- Blocked desktop connections and remote projects until backends are ready, and kept terminal and workspace state across agent restarts.
- Hardened remote-agent paths, sockets, handoffs, and recovery against unsafe permissions, symlinks, stale supervisors, and protocol mismatches.

### Files Panel Reliability

- Isolated Files cache, expansion, previews, and history per workspace.
- Removed deleted folders from the tree, preview history, and the active preview.
- Stopped equivalent watch updates from reconnecting, and reconciled vanished folders through their parent.
- Ordered preview and directory loads across workspace changes, refreshes, and reconnects.

### Sidebar and Diff Improvements

- Persisted sidebar and project expansion between launches; disconnected remotes stay closed until they reconnect.
- Stopped startup from reopening a project you collapsed.
- Started changed-file trees collapsed, remembering an explicit expand.
- Native Diff text selection now opens the annotation composer, matching the file viewer.

### Refined Interface

- Made the full right-panel tab clickable, with close still independent.

### Terminal Runtime Reliability

- Allowed multiple terminal leases per thread and workspace without conflicting runtime identities.
- Capped terminal history from the newest lines without copying the full buffer.
- Added clear terminal lease errors for storage-full, database-busy, and runtime conflicts.
- Hardened terminal locale values and remote modification timestamps.

### Faster Local Server Load

- Coalesced streaming writes and skipped unchanged session state.
- Limited session reconciliation to recent and in-progress work.
- Added a dry-run-first event compaction command with apply and server-stopped safeguards.
- Kept traces for failures and slow spans, dropping fast successful ones from local files.

### Safer Resource Cleanup

- Moved ordinary thread and project resource removal into a restricted Rust cleanup executor with verified roots, path-identity checks, mount and symlink protection, bounded deadlines, and resumable quarantine cleanup.
- Made cleanup durable after deletion commits with immutable plans, proof-bound requests, leases, retries, and startup recovery, while preserving shared attachments and keeping managed worktrees under their existing deletion path.
- Packaged and verified the native cleanup capability with protocol compatibility checks, artifact smoke tests, and platform-specific CI coverage.

### Cleanup and Startup Reliability

- Fixed cleanup after canonical event purges so retained gaps remain part of the event sequence, preventing repeated restore loops and repairing existing mismatched event identifiers during migration.
- Kept temporary baseline rejections inside the same bounded recovery session instead of repeatedly reconnecting, while continuing to reject stale or unsafe delivery generations.
- Prevented cleanup-worker pipe failures from terminating the server, preserving committed deletions while deferred resource cleanup retries safely.
- Normalized Pi model display names before publishing configuration, and cancelled superseded configuration subscriptions so malformed provider data no longer leaves the app stuck connecting or accumulates retry streams.

### Validation

- Added coverage for remote providers, delivery, command recovery, and load bounding.
- Added coverage for baseline recovery, heartbeat reconnect, and terminal history capping.
- Added regression coverage for remote-agent, Files, sidebar, Diff, and terminal work.
- Added regression coverage for native cleanup safety, durable deletion recovery, event-gap replay, retention **Delete now**, configuration delivery, and subscription cleanup.
- Verified formatting, linting, workspace type checks, the full test suite, and the Rust workspace checks.

## v0.2.205 (25 August, 2026)

### Remote Workspace Agent

- Added a managed remote agent for remote workspaces. On first use, bigbud asks permission to install it under `~/.bigbud/agent` on the remote computer and verifies the setup before using the project.
- Built the managed remote agent and its shared communication protocol in [Rust](https://rust-lang.org/) for lower-overhead remote execution, durable recovery, and reliable handling of files, Git, terminals, shell commands, and provider tools.
- Made the managed remote agent the default transport for supported remote workspace files, Git, terminals, shell commands, and provider tools.
- Routed Codex, Claude, Copilot, OpenCode, KiloCode, and Pi through one authenticated per-thread execution path instead of separate direct workspace SSH bridges.
- Added a per-project Direct SSH choice alongside the bigbud remote agent, with verification before saving changes and no automatic switching after an operation is accepted.

### Reliable Workspace Refresh

- Unified local and remote Files refresh around one Rust agent-backed workspace-watch stream, while retaining direct SSH polling as an explicit fallback.
- Added exact versioned events, backend identity, sequence-gap and overflow recovery, transport-loss rescans, and bounded crash recovery so refreshes remain ordered and resilient when a watcher fails.
- Packaged native workspace watchers for every supported release target, with executable, architecture, and real protocol-handshake checks in development, CI, and release builds.

### More Reliable Claude and CLIProxyAPI Sessions

- Hardened Claude Agent SDK turn handling so overlapping sends are rejected safely, stale interrupts are ignored, malformed results fail cleanly, and stream recovery stays bounded and session-aware.
- Made Claude task tracking follow the SDK's real lifecycle, including durable IDs returned by task creation, structured task snapshots, completed and deleted tasks, and protection against ordinary tool descriptions appearing as fake tasks.
- Improved CLIProxyAPI configuration and lifecycle validation with selected-config checks, clearer startup diagnostics, health and authentication verification, live model catalog validation, and coalesced concurrent inspections.

### A Safer, Smarter Browser

- Isolated desktop browser tabs in a dedicated persistent session, denied unexpected guest permissions and pop-up windows, and restricted top-level navigation and redirects to HTTP(S) pages.
- Added URL-or-search handling to the browser address bar, synchronized visit history and bookmarks, and added clearer loading, crash, annotation, and navigation error states.
- Kept visible browser tabs attached to the thread using them, with safe fallback to a background browser when no tab is attached. Browser leases now release correctly after failures, cancellations, timeouts, renderer errors, tab closure, and handoffs.
- Show each website's own icon on its browser tab in the right panel instead of a generic globe, with the globe kept as the fallback when a site has no icon or the icon fails to load.
- Made the address bar quieter while you read: it shows just the site name centered when idle, reveals its field and open-in-default-browser shortcut on hover, and becomes a left-aligned URL editor when you click into it or when a tab is still empty.

### Thread Orchestration and Cleanup

- Restored follow-up messaging for directly delegated threads across authorized projects, aligned orchestration access across providers, and removed the unsupported workspace-path argument from thread creation tools.
- Made normal thread deletion remove only the selected thread. Existing child threads now remain available as standalone threads, while project and automatic cleanup stay bounded to the relevant project and never delete cross-project descendants implicitly.
- Hardened deletion and retention against concurrent work, including safe fence takeover, project-boundary protection, descendant eligibility checks, and recovery of delegation reservations before child threads are created.
- Kept web and mobile thread views synchronized when deleted threads are removed or surviving children become standalone, including mobile detail-cache invalidation.

### Files Preview

- Automatically revealed a file's immediate parent directory when opening or reopening a local or remote preview, expanding the required ancestors and loading only missing directory levels.
- Let workspace file-opening route any in-workspace file into the Files panel when a preview is available, including extensionless files and dotfiles such as Dockerfiles, `.env.example`, and `.gitattributes`.
- Added drag-and-drop from the open file name in the preview header into the composer, matching the existing Files tree behavior for sharing file context.
- Raised the text preview limit from 512 KiB to 5 MiB and removed the client-provided preview byte limit from the project contract.
- Rejected oversized, binary, NUL-byte, and invalid UTF-8 previews with explicit errors instead of truncating or attempting to display non-text content.

### Floating Assistant

- Double-clicking the floating mascot now opens the main bigbud window without also opening compact chat; single-click still opens compact chat after the double-click window has passed.
- Refined the compact pending-approval card in the Floating Assistant while preserving the same approve, deny, and action dispatch behavior as the main chat.
- Aligned compact composer controls with the model picker's typography so the floating chat feels closer to the main composer.
- Refined the main and floating composer project pickers so Chats supplies four shared Recents, stays pinned at the top of the project list, and each project opens its own recent threads and new-thread action.
- Added clearer local and remote project icons and selection check marks across composer menus and the sidebar, while tightening the surrounding icon hierarchy.

### Faster File Search

- Made `Mod+F` current-file aware. When a file preview is focused, matches from that file appear first in the search palette, with global project results still available underneath.
- Added focused preview context, result navigation, and plain-text preview support so search results can take you back to the exact file match.

### Better Diff Annotations

- Hold `Shift` and click a diff line number to annotate that line with the same composer flow used by normal file previews.
- Diff annotations now include the surrounding before-and-after code in your prompt, and changed or renamed files are easier to spot with amber triangle markers in the diff header.

### Validation

- Added regression coverage for browser session isolation, navigation policy, visible-tab routing and lease cleanup, delegated thread access, deletion boundaries, retention safety, migration recovery, and web/mobile synchronization.
- Verified formatting, linting, type checks, and the full workspace test suite.
- Added regression coverage for Claude turn safety, task lifecycle and SDK message decoding, stream recovery, CLIProxyAPI lifecycle, authentication, and model catalog handling.
- Verified the Claude and CLIProxyAPI provider suites with 201 passing tests and 1 skipped test, alongside formatting, lint, and workspace type checks.

## v0.2.204 (19 August, 2026)

### Floating Assistant

- Opened markdown file and external links from compact chat in the main window after navigating to the source thread.
- Kept those compact-chat file and link handoffs working after the first click, instead of only focusing the main window once the in-app browser or file preview had loaded.
- Stopped Electron from aborting in-app browser navigations (`GUEST_VIEW_MANAGER_CALL` / `ERR_ABORTED`) when compact chat or the browser panel opened a new URL while a previous page was still loading.
- Replaced completed-thread check marks in the compact chat picker with colored status dots that match the sidebar, including green for completed work.

### Refined Settings

- Grouped new-thread defaults, archive and delete confirmations, and automatic cleanup into one **Threads** section on the General page.
- Removed the extra day picker from **Delete eligible threads now**; you choose the cutoff in the confirmation dialog, and the **Delete now** button matches the automatic-period control width.
- Reduced Default chat folder and Learning folder path labels to a smaller monospace size so they sit with the rest of the settings controls.

### Safer Thread Cleanup

- Moved thread deletion and automatic cleanup onto the server. Root chats and their descendants now go through one pipeline, and Settings and the sidebar follow real cleanup events instead of polling.
- Made **Delete now** use the period you confirm in the dialog, and made the preview count match what actually gets cleaned up. Age follows the latest user message, the same clock as Recents.
- Kept deletes fail-closed: after a delete is committed, chats stay hidden, file-cleanup problems no longer restore them, 1-, 2-, and 3-day periods work in the database, and bigbud waits for cleanup to settle before navigating away.

### More Reliable Chats and Providers

- Hardened provider recovery so turn identity is preserved across health inspection, stream and process recovery, and direct dispatch, and aligned chat and sidebar status with that recovery state.
- Connected OpenCode session status, questions, and permission checks to active-turn inspection so idle turns can complete explicitly while unexpected statuses keep local state.

### Validation

- Added regression coverage for server-owned deletion and retention, preview and claim eligibility, compact-chat link handoff, mascot shell startup, provider recovery, and OpenCode turn inspection.
- Verified formatting, linting, and workspace type checks.

## v0.2.203 (17 August, 2026)

### Floating Assistant

- Added chrome and matte finish options for the floating hand mascot, with matching animations and saved preferences. New installations turn the Floating Assistant on and use the matte hand unless you already saved a preference. The mascot also points when bigbud shows an in-app toast or a task-completion notification.
- Added recent thread and project navigation to the floating chat, including project-specific thread lists, new-thread actions, recent completion indicators, and safe switching when an unsent draft exists.
- Matched floating-chat composer and provider/model picker sizing more closely to the main chat while preserving the shared chat controls and sidebar ordering.
- Reworked mascot synchronization to use bounded catalog loading, event replay, reconnect recovery, and placeholder threads instead of waiting for a full snapshot, so the mascot can reflect active work sooner and on larger local databases.

### More Reliable Desktop Startup

- Fixed macOS development and packaged applications appearing as background processes instead of normal foreground apps. bigbud now remains available in the Dock and Cmd-Tab, with coverage for activation policy and application identity.
- Added **Restart bigbud** in Application settings (desktop only), just above Diagnostics, as a manual recovery hatch. It relaunches the app and stops the local engine; in-flight turns and unsent composer text do not survive.

### Safer Thread Cleanup

- Added a migration that reconstructs missing thread and project deletion markers from canonical deletion events, allowing stalled cleanup jobs to finish safely while preserving existing markers.

### Refined Settings

- Marked settings actions that leave the app with an arrow-up-right icon after the label, including About links, **View changelog**, **Open logs folder**, provider setup guides, and System Settings.

### More Reliable Chats

- When provider health is still unconfirmed, sending now starts a new turn instead of waiting in the queue. A short toast explains that you can keep going, and both turns may show briefly if the last one is still running.
- Timed out stuck event replay and startup recovery after 15 seconds so a hung snapshot no longer blocks live chat updates.
- Limited startup session and latest-turn loading to the same operational thread window as chats, instead of reading those full tables, so large local databases start more reliably.

### Validation

- Added regression coverage for mascot synchronization, mascot preferences, deletion-marker backfill, floating-chat completion navigation, and macOS application identity.
- Verified focused floating-chat browser coverage, formatting, linting, and workspace type checks.

## v0.2.202 (16 August, 2026)

### Floating Assistant

- Added an optional Floating Assistant in **AI** settings. Its draggable caller stays available alongside the main app, opens a compact chat across your desktop Spaces, and does not close bigbud when you hide that chat.
- Added a choice of floating callers: the bigbud logo in an app-icon-style tile, or a transparent hand mascot that gives a thumbs-up at rest and waves when you hover. New installations use the hand mascot by default.
- Added an optional default provider and model for new floating chats. When you leave it unset, bigbud uses your most recently submitted model instead.

### Faster, Safer File Browsing

- Added per-workspace Files preview history with **Back** and **Forward** controls, including mouse navigation buttons. bigbud restores your recent preview, cursor position, and scroll position for text, Markdown, and notebook files after you switch workspaces or restart.
- Prevented stale directory responses from replacing the current Files tree after a workspace switch or newer request. Already handled file-open and directory-navigation requests no longer replay when you reopen the panel.
- Removed deleted and renamed files from preview history with clear feedback, and close renamed previews rather than opening a potentially unrelated path.
- Refined file preview headers with compact breadcrumbs, full-path tooltips, and dedicated navigation and close controls.

### Local and Remote Projects, Independently

- Separated local and remote project catalogs so their startup loading, pagination, retries, cursors, and failures no longer affect one another.
- Loaded one bounded page for each catalog at startup while preserving the selected project's priority. Each sidebar section now shows the exact number of projects available to load, with **Load n more projects** capped at five and **Load all n projects** when more remain.
- Added targeted database indexes and query coverage for efficient project catalog loading at scale.
- Added project results to the Command Palette, including unloaded local and SSH projects. SSH projects verify their connection before opening.
- Replaced the static SSH badge with live connected, connecting, and disconnected status in the sidebar.

### SSH Project Editing and External Tools

- Added editing for SSH-backed projects, with target verification, retained-worktree safeguards, optimistic update checks, terminal target updates, and provider-session reconfiguration.
- Fixed macOS IDE launches so detected applications, including Zed, open the active project or worktree instead of only activating. Positioned file navigation continues to use editor-specific command-line arguments.
- Added a separate external-terminal picker with verified availability and working-directory launches, independent from your preferred code editor.

### More Reliable Chats and Providers

- Added persisted, provider-neutral supervision for turns that stop producing events. bigbud can inspect silent turns, surface recoverable health states, and safely reconcile them with bounded checks.
- Routed automatic follow-ups and queued-prompt delivery through shared safety gates, so they remain queued whenever a turn, session startup, active run, or pending interaction is still in progress.
- Preserved exactly-once queued follow-up delivery across provider completion, failures, terminal activity, replay, and idle-versus-active races. The composer now makes an unconfirmed provider-health state clearer.
- Added Provider Settings controls to hide individual providers from the composer and `/model` menu, with a safe fallback when your current provider becomes hidden.

### Reliable Automations

- Made automation chats server-owned: creating an automation creates its dedicated chat atomically, prevents direct deletion while it is in use, and removes the chat after its final automation is deleted.

### Automatic Thread Cleanup

- Added 1-day, 2-day, and 3-day automatic cleanup periods alongside 7, 14, 30, and 90 days. Every finite period now enables daily automatic cleanup; **Never** remains available to disable it.
- Made daily and confirmed cleanup durable across recovery and restarts, including repaired interrupted purge and projection-baseline recovery, so work waits and resumes safely when it can proceed.
- Prioritized manual cleanup at safe checkpoints, coalesced equivalent manual requests into one run, and kept individual retry delays from stopping other eligible threads.
- Improved the cleanup confirmation dialog and status with direct one-off period selection, clearer deletion and preservation details, understandable estimates and exclusions, and plain-language waiting and progress updates; added durable retries, safe worker wake-ups, and regression coverage.

### More Reliable Desktop Startup

- Prevented an optional Plugin Store refresh from stopping the Windows backend when Git is unavailable.
- Kept desktop startup backoff active until the backend has accepted readiness, rejected stale or terminal readiness records, and avoided accessing destroyed Electron window contents during cleanup.

### Validation

- Added regression coverage for Files history, workspace isolation, stale directory results, preview restoration, removed paths, request consumption, and header navigation.
- Added catalog, migration, query-plan, SSH reconfiguration, external-launcher, provider-liveness, queued-prompt, cleanup, and desktop-startup coverage.

## v0.2.201 (12 August, 2026)

### Faster Startup and Reliable New Chats

- Fixed newly created chats failing to send when their project was outside the initial catalog. bigbud now loads authoritative project and execution-target details before creating the draft and applying remote-access checks.
- Reduced initial project loading to the single most recently used or restored project, and fixed the first **Load 5 more projects** request so it does not skip projects newer than the initially prioritized project.
- Kept targeted lookups from disturbing catalog pagination, coalesced simultaneous requests, prevented competing drafts, and added clear feedback when a new thread cannot start.

### More Reliable Provider Recovery

- Added structured provider recovery states, failure classifications, bounded automatic retries, and short manual retries, distinguishing temporary launch failures from problems requiring installation, configuration, authentication, or an upgrade.
- Prevented overlapping startup, background, Settings, and manual checks from replacing newer provider state; limited checks to three concurrent probes and moved routine health checks from every minute to every five minutes.
- Excluded disabled and user-action providers from periodic checks, removed Copilot's stale status cache, and added redacted diagnostics for recovery attempts, scheduling, exhaustion, and superseded work.

### Faster OpenCode and KiloCode Workflows

- Split OpenCode and KiloCode startup into fast availability checks and asynchronous catalog enrichment, with persistent Models.dev caches and a bundled fallback keeping providers usable while live discovery completes or recovers.
- Kept healthy shared provider servers warm, shared concurrent starts, invalidated unhealthy processes, and safely restarted them after unexpected exits or binary changes.
- Preserved sub-provider routing and custom models, improved shutdown of local and remote processes, retained KiloCode's `~/.kilo/bin/kilo` installer fallback, and added clearer recovery guidance.

### Clearer Settings and Desktop Experience

- Added persistent grouped recovery notices with **View providers** and **Review providers** actions, validated Provider Settings deep links, and safer fallback provider selection while a new chat's chosen provider is still recovering.
- Reduced the model picker's initial rendering from ten entries to five, kept incremental loading bounded for very large catalogs, and retained opened provider catalogs across menu reopenings.
- Merged login-shell and inherited desktop PATH entries, and detected the account login shell when macOS GUI launches do not provide `SHELL`, improving CLI discovery.

### More Reliable Notes and Kanban

- Fixed an intermittent issue that could prevent Notes or Kanban boards from loading when a file reported an invalid modification time. bigbud now uses a safe fallback timestamp instead.

### Recent Chats

- Fixed Recents showing only the initial chat preview. The sidebar keeps its fast startup behavior, then uses the same **See more**, **Show less**, and **Load more** controls as Projects so every chat remains reachable.

### Validation

- Added regression coverage for bounded project startup and pagination, on-demand project loading, provider recovery and classification, catalog enrichment, authoritative execution targets, and cursor-safe merging.
- Added lifecycle, browser, and unit coverage for warm provider servers, recovery notices and Settings links, launch-time provider fallback, desktop environment handling, and bounded rendering of large model catalogs.
- Added regression coverage for invalid or missing Notes and Kanban file timestamps.

## v0.2.200 (10 August, 2026)

### Plugin Store and Skills

- Added a Plugin Store with searchable catalog and detail pages, artwork, install controls, update notifications, and sidebar navigation.
- Added secure, provider-neutral skill discovery and installation, so installed plugin skills can be used from the composer, messages, and Orchestra regardless of the selected provider.
- Protected plugin updates and artwork delivery with validated manifests, immutable installed revisions, and safe asset-path handling.

### More Reliable Workflows

- Added configurable automatic thread cleanup with previews, confirmation, recovery-aware scheduling, and safe deletion of eligible inactive threads.
- Improved provider recovery, queued prompts, thread history, and cleanup of browser, terminal, computer-use, checkpoint, and attachment resources across restarts and deletions.
- Prevented persisted threads, including delegated parent threads, from being recreated before their stored state has been restored.
- Kept desktop bridge validation correct when a packaged installation uses its configured Node executable.

### Faster Startup and Provider Discovery

- Provider discovery now publishes immediate, provider-specific snapshots for Claude, Codex, and GitHub Copilot, so the registry can expose model choices and availability feedback while optional CLI or SDK checks continue in the background.
- Mounted the application shell and selected chat route beneath the startup splash as bootstrap work continues, reducing the blank-screen delay while preserving the startup transition.

### Bounded Project Loading

- Limited startup to the first project catalog page and the selected project's thread summaries, keeping initial loading bounded for workspaces with many projects.
- Added sidebar controls to load five more projects or all remaining projects on demand, with request coalescing, retry feedback, and protection against stale pagination results overwriting newer state.
- Preserved live project metadata and deletion updates while catalog pages are loading, preventing stale snapshots from resurrecting deleted projects or replacing newer project changes.

### Refined Interface

- Added in-page Settings filtering that preserves the query while navigating, shows matching controls and sections only, and reports when no setting matches.
- Replaced the text-based scroll-to-bottom control with a compact circular down-arrow button aligned with the send action.
- Added a shared centered layout for Usage and Scheduled pages, and refined permission, Git action, and pending-approval dialog presentation.
- Reduced collapsed work-log groups to two entries and kept virtualized timeline sizing correct when expanding and collapsing them.

### Validation

- Added regression coverage for provider initial snapshots, bounded project pagination and stale-result handling, project-event reconciliation, startup rendering, and work-log virtualization.
- Passed formatting, linting, and type checks, along with focused Settings-search, startup, project-loading, and scroll-control browser coverage.

## v0.2.104 (4 August, 2026)

### Automatic Thread Cleanup

- Added configurable automatic thread cleanup for inactive, unpinned threads after 1 day, 2 days, 7 days, 14 days, 30 days, or 90 days, with **Never** available to disable scheduled cleanup.
- Added cleanup previews, one-time confirmation challenges, manual deletion of eligible threads across projects, progress reporting, and recent cleanup history in General settings.
- Coalesced equivalent manual cleanup confirmations, prioritized manual work at safe page checkpoints, kept active progress visible ahead of queued runs, and isolated failed-item backoff from successful page continuation.
- Protected existing installations with a safe rollout default and made retention policy state server-authoritative, so malformed or direct settings-file edits cannot silently enable or shorten retention.
- Added a dedicated cleanup service and recovery-aware scheduling path, so automatic cleanup can pause, retry, or require manual attention without blocking normal startup.

### Provider Controls and Reliability

- Fixed CLIProxyAPI-backed chats so follow-up messages no longer fail after the first reply when the active session does not need context-window rollover.
- Added model-aware Pi thinking levels and a Claude **Ultracode** workflow option when supported by the selected model, with persisted model settings applied to provider sessions.
- Claude effort choices now follow the selected model's available capabilities, while known Claude models retain sensible controls if live capability details are temporarily unavailable.
- Improved provider session admission and recovery with startup timeouts, stale-session cleanup, explicit recovery modes, safer persistence during races, and fresh CLIProxy sessions when native resume state cannot be trusted.
- Improved provider, terminal, browser, and computer-use lifecycle persistence so resources are released predictably during deletion, restart, and recovery flows.

### Queued Prompts and History

- Queued-prompt events now update live thread state incrementally and idempotently when prompts are added, removed, or flushed.
- Fixed history decoding so pending placeholder rows cannot replace a thread's latest real turn.

### Safer Cleanup and Recovery

- Hardened thread deletion with activity tracking, deletion markers, verified projection baselines, bounded retries, execution leases, resource identity checks, and manual-recovery handling.
- Cleanup now accounts for thread attachments, checkpoints, provider logs, terminal history, project memory, notes, Kanban data, managed worktrees, and active runtime resources while preserving attachments still referenced by retained threads.
- Added clear deferral and failure handling when threads are active, provider cleanup is under pressure, maintenance is unavailable, or recovery work is incomplete.
- Added safer cleanup for browser sessions, computer-use work, terminals, shells, and provider logs, ensuring active resources are settled before their associated thread data is removed.

### Refined Dropdown Menus

- Limited dropdown menus, including the model picker and composer settings, to half the window height with internal scrolling, keeping long option lists contained and easier to use.

### Validation

- Added regression coverage for retention policy authority, previews and consent challenges, scheduling and retries, purge manifests and resource claims, attachment sharing, runtime cleanup, provider recovery, Pi and Claude model traits, retention RPCs, settings UI state, queued prompts, and latest-turn projection.

## v0.2.103 (3 August, 2026)

### More Reliable Data Recovery

- Hardened local data recovery after migrations, restarts, and cleanup. bigbud now validates required data before reusing a recovery workspace, rebuilds stale workspaces when needed, and removes temporary SQLite artifacts after verification.
- Prevented concurrent recovery checks from repeating the same work and added a bounded cooldown after failed verification, so repeated startup or maintenance attempts fail predictably instead of compounding the original problem.
- Improved deletion cleanup by checking the full batch's recovery requirements before purging, reducing the risk of cleanup running against an unverified local state.

### Changelog and Help

- Added a What's New overview at the top of the changelog with quick highlights for Orchestra, Claudex, agent browser preferences, and durable queued prompts, making the latest improvements easier to scan.
- Updated the Help menu's **What's new?** item to open that overview directly, so users reach the latest highlights without scrolling through the full release history.

### Marketing Site Reliability

- Removed an obsolete marketing CSS configuration that could make clean Cloudflare Pages builds depend on an undeclared locally hoisted package. Marketing deployments now rely on the declared Vite integration and can build consistently from a clean install.

## v0.2.102 (2 August, 2026)

### Agent Notes and Kanban

- Added provider-neutral tools that let agents list, read, create, and update global notes and Kanban cards alongside items from the current project. Every result identifies its scope, while cross-project access and agent-driven deletion remain structurally unavailable.
- Added safe Kanban move and reorder tools with optimistic concurrency protection, exact content preservation, and shared support across Codex, Claude, Copilot, OpenCode, Pi, and bridge-based providers.

### Agent Thread Coordination

- Agents can now list threads across supported providers, with filtering, pagination, optional excerpts, and deleted-thread exclusion, making it easier to find and continue relevant work without leaving the active conversation.
- Agents can send a follow-up message to another thread in the same project, either starting it when idle or deliberately adding the message to its queue, so multi-thread work can stay coordinated without unsafe cross-project access.

### Durable Queued Prompts

- Rebuilt queued prompts as durable orchestration state shared by desktop and mobile. Queued messages now survive refreshes and restarts, can be removed or flushed predictably, and automatically resume when a thread becomes ready, so work-in-progress instructions are less likely to be lost.

### Refined Application Settings

- Refreshed the About settings page with a clearer application header, direct links to bigbud resources, and a searchable version entry while keeping update checks, diagnostics, and manual installation guidance close at hand.

### Reliability & Maintenance

- Split large orchestration, provider-tool, settings, and picker modules into focused files, with regression coverage for queued-prompt recovery and provider-specific tool registration, keeping the codebase within its maintainability limits without changing established behavior.

### Recent and Pinned Threads

- Fixed a bug where recent and pinned chats could disappear after restart. They are now restored from the durable projection, including pinned threads outside the initially loaded project list, while sidebar membership stays bounded and synchronized through replay and live updates.

### Agent Browser Preferences

- Added a Default agent browser setting in AI preferences. Agents now use bigbud's built-in browser by default, or your system default browser when selected, while explicit browser requests always take priority. System-browser navigation clearly requires the desktop app, full-access mode, and enabled computer use.

### Clearer Computer Use Notifications

- Removed diagnostic emoji from Computer Use permission and repair messages. Each status now appears on its own clean line in toast notifications, while Settings keeps familiar icons to show whether individual permissions are granted.

## v0.2.101 (31 July, 2026)

### Desktop Startup Recovery

- Made desktop startup status more truthful after an update: bigbud now shows `Starting bigbud` while the local backend starts and `Upgrading local data, please wait` when local data is being upgraded.
- Kept local-backend recovery retries active for up to 10 minutes, with a timeout that can still reconnect automatically if startup completes later. After 30 seconds, bigbud shows a persistent wait notice instead of leaving the delay unexplained.

### Safer Startup Diagnostics

- Added clear, categorized guidance when local startup cannot finish, with optional technical details for troubleshooting.
- Bounded and redacted production diagnostics before they reach the app, while retaining richer crash context in unpackaged development builds.

### Durable Desktop Crash Logging

- Added rotated, redacted local desktop and backend lifecycle logs, including reliable main-process and backend crash capture during startup, shutdown, and unexpected process exits.

### Validation

- Added regression coverage for startup status reporting, timeout recovery, diagnostics validation and redaction, production log rotation, backend status-pipe parsing, and desktop reconnect behavior.

## v0.2.100 (31 July, 2026)

### Faster, More Reliable Projects and Threads

- Restored every project to the sidebar after a restart while continuing to load conversation lists and full thread history only when needed, keeping startup responsive for larger project collections. Long conversations open with recent history first, then load older messages and additional sidebar rows on demand.
- Improved thread recovery so selected conversations, older messages, pending requests, plans, approvals, and live updates remain synchronized while history loads.
- Preserved remote-project classification after restart and prevented duplicate projects for the same workspace and execution target.
- Improved recent-thread ordering and timestamps by prioritizing the latest user message and safely falling back to the conversation’s creation time.
- Moved existing pinned conversations from legacy settings into durable thread storage, preserving their order and ensuring the migration can be safely retried.

### More Dependable Data Recovery

- Hardened cleanup, restart, and database-repair handling so interrupted deletion work, projection recovery, and older installations are less likely to lose access to project or conversation data.
- Made conversation and project deletion safely resumable after an interruption, removing owned attachments, managed worktrees, memory, notes, and Kanban data while preserving the original project workspace.
- Repaired installations missing the notes projection schema and made background maintenance independent from app readiness, so bigbud can become available without waiting for cleanup work.

### Refined Conversation Experience

- Expanded transcript-outline previews and let them extend beyond the narrow timeline rail, making hovered user messages easier to read.
- Sorted providers alphabetically by their displayed names for a more predictable model-picker experience.
- While a chat is working, the status line now cycles through “bigbuding” too, so the spinner copy stays friendly and on-brand.

### CLIProxyAPI Reliability

- Preserved Electron’s Node runtime mode for isolated CLIProxyAPI sessions, improving CLIProxyAPI-backed chat startup in the desktop app.

### Validation

- Added regression coverage for project-catalog recovery, lazy thread loading and hydration, pinned-thread migration, remote-workspace identity, projection recovery and cleanup, CLIProxyAPI runtime configuration, provider ordering, and transcript-outline behavior.

## v0.2.0 (30 July, 2026)

### More Reliable Agent Workflows

- Updated the Claude provider for Agent SDK 0.3.219 with more reliable streaming, approvals, user-input handling, task tracking, MCP integration, recovery, interruption, resume, and capability reporting, so conversations are less likely to lose progress or need a restart.
- Added durable orchestration task projections so task progress survives restarts, stays ordered when events arrive late, and remains available in historical thread views, making multi-step work easier to follow.
- Added standalone agent threads that can work on self-contained tasks in the current or another authorized project, remain visible as normal threads, and optionally be monitored until completion without opening another editor.
- Expanded provider-neutral runtime accounting and orchestration tools across Codex, Claude, Copilot, OpenCode, and Pi, including safer MCP bridges, pinned-thread controls, bounded diagnostics, and richer activity reporting for more predictable multi-agent sessions.
- Added a provider-neutral capability catalog with bounded LP/Skit context updates, dynamic skill, agent, and MCP discovery, persistent context-epoch diagnostics, and one-shot context-limit recovery, helping agents retain reliable awareness of available tools without repeating large prompts.
- Agents can now pin or unpin threads when you ask, and list all pinned threads across projects, making important conversations easier to find without leaving the active chat.
- Added Git-backed path checkpoints so files and folders can be captured and restored from the workspace, giving you a safer way to undo changes without affecting an active thread.
- Fixed Copilot startup under Electron by resolving the bundled platform-native runtime instead of launching the JavaScript wrapper, so Copilot can start reliably in the desktop app while still honoring custom binary paths.
- Isolated Cursor discovery probes in a temporary workspace so searches do not enter protected home-directory application data or repeatedly trigger macOS privacy prompts.

### CLIProxyAPI (aka Claudex) Is Here

- **[CLIProxyAPI](https://help.router-for.me/introduction/what-is-cliproxyapi.html) (aka Claudex) is now built into bigbud.** Connect your existing local proxy and its live model catalog appears directly in the provider picker, ready for new chats without juggling endpoints or leaving the app. ![CLIProxyAPI in bigbud](https://assets.bigbud.app/content/CLIProxyAPI.png)
- Setup is one path and one click: point bigbud at your CLIProxyAPI config, then start or retry it from Settings or the model picker while bigbud validates the local connection, credentials, Claude CLI, and available models.
- Every chat gets an isolated Claude-compatible session with safe model switching and persisted selections, while unsupported background workloads fall back cleanly instead of silently using the wrong provider.

### Safer, More Dependable Computer Use

- Updated the CUA driver to the 0.9.1 desktop lifecycle with managed runtime activation, policy validation, daemon startup and recovery, health checks, cleanup, diagnostics, MCP tool validation, and reset handling after uncertain actions, so computer-use sessions recover more safely when something goes wrong.
- Improved computer-use permission handling with host-bundle attribution, clearer startup repair guidance, Settings status, and coalesced concurrent permission requests, so setup is easier to understand and duplicate native dialogs are avoided.
- Added runtime verification coverage for the bundled computer-use components, helping keep desktop control dependable across supported platforms.

### A More Useful In-App Browser

- Added structured navigation error pages with failure details and responsive reload and back actions, so a failed page gives you a clear way to recover instead of leaving a blank browser panel.
- Expanded browser context menus with safe actions for selected text, links, images, editable fields, external opening, web search, sending content to chat, and developer inspection, reducing the need to switch tools for common actions.
- Added reliable context-menu dismissal, viewport-aware positioning, keyboard navigation, and Cmd/Ctrl+Shift+C toggling, making browser actions easier to access and control.
- Added guarded certificate-exception handling for desktop browser tabs. Invalid certificates remain rejected by default; an exception requires explicit confirmation, applies to one navigation on the exact guest tab, expires after 60 seconds, and cannot be approved for agent-controlled tabs.

### Clearer Usage and Fewer Interruptions

- Repaired databases that recorded the previous usage migration before its schema was complete, preserving existing contributions so Usage data remains available after an update.
- Restored context-window warning rearming at 125% of the configured threshold and made unavailable-provider Usage warnings dismissible for the current session, reducing confusing or repeated notices.
- Simplified context-window recovery around handoff by removing the provider-dependent compact action from warnings and composer commands, giving every supported provider one predictable way to continue with fresh context.
- Normalized recently used model storage so invalid, stale, and legacy provider records are discarded without losing valid models, keeping model pickers cleaner and more dependable.
- Updated Pierre diffs to stable 1.2.12 and improved desktop packaged logging and workflow integration for a smoother editing and troubleshooting experience.

### Faster Right-Panel Access

- Updated the right-panel launcher with a compact three-column tool grid, larger icons, clearer labels, and hover tooltips that show descriptions and shortcuts, so Browser, Files, Notes, Kanban, Terminal, Git, and Diff are easier to scan and open. ![Updated right-panel launcher](https://assets.bigbud.app/content/HOK1lZrWMAIbRIb.png)

### Keyboard Shortcuts

- Added `Cmd/Ctrl+Shift+S` to show or minimize Sidecar, making the temporary conversation faster to access.
- Added `Cmd/Ctrl+Shift+T` to show or hide Tasks, making the active workflow plan faster to access.

### Branch Management

- Rebuilt the branch picker around the provider/model menu pattern, with searchable branch rows that open natural side submenus for checkout, copying, renaming, deletion, and hosted branch links without mixing combobox and menu semantics.
- Added safe local branch rename and delete operations across the Git service, WebSocket contracts, and web client. Rename uses a persistent dialog, while deletion always confirms and protects the current, default, worktree-bound, remote, and unmerged branches.
- Added direct `View on GitHub` and `View on GitLab` actions for supported public remotes, including HTTPS, SSH, SCP-style, nested GitLab groups, upstream tracking, and safely encoded branch refs.
- Improved startup Computer Use notices so missing desktop permissions are listed by name and users receive actionable repair guidance instead of an incomplete or opaque status message.

### Clearer Release Channels and Downloads

- Added approved Beta, Preview, and Nightly release channels with consistent identity across desktop, web, marketing, installers, artifact names, and download links, so you can tell which build you are using before downloading or installing it.
- Stable releases remain plain bigbud, while release validation rejects unsupported prerelease suffixes and desktop updates stay on the stable update track for every channel, reducing the chance of receiving an unexpected build.
- Updated release and distribution documentation, refreshed marketing download metrics, and improved download selection for approved prerelease assets, making it easier to find the right download.

## v0.1.654 (15 July, 2026)

### Usage

- Rebuilt Usage accounting around canonical, persisted token-consumption contributions for Codex, Claude, Copilot, OpenCode/KiloCode, and Pi. Provider, model, and interaction mode are captured when usage occurs, keeping historical attribution correct even after a thread's settings change and avoiding cumulative-token overcounting.
- Usage contributions now update transactionally, resist stale replay writes, retain consumption through reverts, and rebuild historical data in resumable background batches rather than delaying startup.
- Usage summaries now read directly from the focused projection instead of a full orchestration snapshot, recover cleanly when a session is replaced, and show background-indexing progress. Providers without reliable data, including Cursor and Devin, are explicitly marked unavailable rather than estimated.

### Reliability & Maintenance

- Made Orchestra wait for the specific assigned turn to start and settle, with predictable handling for failed, interrupted, stopped, and missing sessions.
- Added a daily cleanup job for temporary handoff Markdown documents older than seven days, leaving unrelated files alone and tolerating missing folders and recoverable file-system failures.
- Matched the floating Tasks card's native scrolling, stable scrollbar gutter, and overscroll behavior to Sidecar for a more consistent compact-panel experience.

### Marketing & Documentation

- Modernized the marketing site for Astro 7, including the current Tailwind/Vite integration, a scrollable mobile documentation table of contents, richer llms.txt content, docs sitemap coverage, and Organization/WebPage structured data.
- Refined the homepage into a clearer product story with introductory visuals, provider and workflow showcases, direct documentation handoff, advanced-workflow coverage, and motion-safe fallbacks. The latest polish makes existing subscriptions and API-key flexibility easier to find and strengthens the advanced-workflow call to action.

## v0.1.653 (13 July, 2026)

### Memory & Self-Improvement

- Added automatic background learning that helps bigbud become more useful over time without slowing down the active conversation. After a successful turn, the provider and latest model used for that work can preserve confirmed preferences, durable knowledge, and project-specific context for future chats.
- Personal preferences, reusable global knowledge, and project knowledge stay separated in local Markdown memory, so future agents receive the right context without mixing one project's conventions into another. Project memory is removed automatically when its project is deleted.
- Skills you own in Codex, OpenCode, Claude, and other providers can now receive targeted improvement suggestions when they are explicitly used. bigbud shows the exact patch and changes nothing unless you approve it; rejected, stale, unsafe, and whole-file changes are never applied, while bigbud's native skills always remain untouched.
- Memory updates and skill suggestions survive server restarts, include clear in-app notifications, and work across supported providers, desktop platforms, and the mobile companion.

### In-App Browser

- Agents can now use bigbud's built-in browser to visit pages, read content, take screenshots, click, type, scroll, and move between pages — whether you want to watch them work or let them browse in the background.
- A blue cursor shows when an agent is controlling a tab. When the work is done, the page stays open for you, control returns automatically, and a short message lets you know the tab is yours again.
- You can close a tab at any time. If an agent is still using it, bigbud asks for confirmation first; you can also tell an agent to close selected tabs, even when they were opened or controlled by another agent.
- Up to five browser tabs can be open at once. When all five are in use, the agent shows which tabs are open and asks which one you want to close instead of removing one without permission.

### Sidecar

- Added **Sidecar**, a temporary second chat opened from **Quick actions** or the compact composer menu. It floats above the main composer, uses the familiar chat rendering and compact orchestration-style composer, and can be resized within the chat column. ![Sidecar floating above a main chat](https://assets.bigbud.app/content/sidecar.png)
- Sidecar is ephemeral: minimize it to reclaim the screen and revisit the conversation later, or close it when you are finished to remove it permanently. Its live activity dots and working status make it easy to monitor without taking over the active conversation.
- Use **Add chat as context** to place the Sidecar transcript into the active thread as a normal context attachment; selecting that attachment restores the floating Sidecar instead of opening a full-page thread.
- Sidecar stays private to the floating panel, outside the sidebar, search, archives, recents, notifications, mobile thread lists, and direct full-page navigation.

### Quick Actions & Composer

- Added **Sidecar** immediately before **Orchestrate** in both quick-action entry points, with clear availability rules so the action is offered only after a chat exists and is ready to host a temporary conversation.
- Made **Quick actions** available in every chat thread, even when it has no project directory. **Orchestrate** and **Show/Hide Tasks** remain available independently of Git, while the Git submenu appears for chats only when their active folder is a Git repository.
- Extended the shared composer surface so embedded chat experiences can reuse the normal provider, model, attachment, approval, and prompt behaviors without registering duplicate global keybindings or terminal effects.
- Composer image attachments now have a dedicated persistence path that keeps drafts consistent while files are being read, switching threads, or rendering an embedded conversation.

### Sidebar & Thread Navigation

- Added a compact pinned-thread preview with a **See more / Show less** control so the fifth pinned thread stays reachable without raising the existing five-pin limit.
- Added a footer **Help** button with a question-mark menu for getting started, what's new, keyboard shortcuts, tutorials, and the bigbud X account, all opening in the in-app browser.
- Refined the sidebar update pill into a dedicated download-progress state, with a reusable progress bar, a cleaner hidden-by-default action state, and a small development preview mode for testing the downloading flow.
- Kept temporary Sidecar conversations out of thread navigation, search, archives, recents, global activity notifications, and mobile synchronization while preserving their live provider-backed state for the floating panel.

### Desktop

- Kept the desktop development window in sync with the sidebar update preview state so the downloading UI can be exercised locally without waiting for a real update download.

### Plans

- Refined the floating Tasks card so overflow stays inside the card with stable scrollbar space, and tightened the header and body typography to better match the chat work-log presentation.

### Scheduler

- Fixed cron validation for impossible month/day combinations so invalid schedules fail immediately instead of exhausting the scheduler search window.

### Marketing

- Constrained changelog and docs images so release-note screenshots and embedded media stay inside the reading column instead of stretching the page.
- Hardened the marketing download-stats refresh so GitHub rate limits fall back to cached data instead of breaking the site build.
- Tightened the docs **Using bigbud** section with shorter feature summaries and moved Orchestra to the top for quicker discovery.

### Validation

- Verified the release with the repository formatter, linter, typecheck, and full Vitest test workflow.

## v0.1.652 (8 July, 2026)

### Plans

- Replaced the old plan sidebar with a floating **Plan** card that stays closer to the active conversation while still showing current steps and proposed plans. ![Floating Plan card showing current steps and task progress](https://assets.bigbud.app/content/plan-card.png)

- Added plan-card actions for copying a proposed plan, downloading it as Markdown, or saving it straight into the current workspace.
- Mapped OpenCode native `todo.updated` events into bigbud's shared plan-update flow so task progress stays in sync for OpenCode and KiloCode sessions too.
- Added **Show/Hide Tasks** access to both the composer controls menu and the header quick-actions menu, so the floating Tasks/Plan card is reachable from either surface even before a plan is active.
- Expanded floating Tasks/Plan tracking to **all providers** with a hybrid runtime model: providers with native plan/todo events keep using them, while Pi and Copilot now fall back to a shared `update_plan` tool that feeds the same canonical plan-update flow.
- Tightened provider task-tracking instructions so agents call `update_plan` earlier and keep the floating Tasks card in sync throughout multi-step work instead of waiting until the end of a turn.

### Desktop

- Added a macOS-only **Window Material** preference under **Settings → General** with **Automatic**, **Solid**, and **Translucent** options, plus native desktop wiring and matching translucent app chrome so the change applies immediately.
- Fixed packaged macOS app icon handling so installed builds resolve the bundled icon correctly and stop overriding the Dock icon at runtime, keeping the running and closed app icons consistent.

### Usage

- Added **Usage** insights that help you understand where tokens go across every provider and model in bigbud — totals, trends, token mix, and plain-language explainers for cached, input, output, and reasoning tokens, all from activity stored locally on this device. ![Usage breakdown view with Ranking and Share toggles](https://assets.bigbud.app/content/Screenshot%202026-07-08%20at%2022.46.04.png)

- Compare providers and models with **Ranking** and **Share** breakdown views, plus matching icons on overview cards so the dashboard reads like the rest of the app.
- Chart tooltips and month labels follow your locale, and the **All** range groups activity by UTC month while filtering invalid timestamps before they can skew long-range totals.

### Sidebar

- Fixed sidebar swipe-reveal handling for project and thread rows by using native non-passive wheel listeners, keeping the gesture reliable without passive-listener warnings.

## v0.1.651 (7 July, 2026)

### Orchestra

- Added **Orchestra** from the composer and quick-actions menus: set a score name, choose multiple players with their own provider/model and cue, then press **Play** to launch each part as its own child thread.
- Orchestra can run players **together** or **in sequence**. Sequential runs use handoff between child threads so each next player receives a clean summary from the previous one instead of a raw transcript dump.
- Orchestra runs now create a fresh parent score thread automatically, so you no longer need to start a normal chat first. Child thread titles are prefixed with the score name so related runs are easy to spot in the sidebar.
- Orchestra keeps the setup dialog aligned with the actual launch state, so once child threads are created the run moves forward cleanly instead of inviting duplicate retries.

<iframe src="https://www.youtube-nocookie.com/embed/xuj5rBaKPVQ" title="bigbud: Orchestra"></iframe>

### Usage

- Added a local **Usage** dashboard under **Scheduled** in the sidebar, with 24h, 7d, 30d, and All ranges for reviewing token usage stored on this device.
- Usage now shows total tokens, top provider, top model, streak, time-series token activity, token mix, and provider/model breakdowns with bar and pie chart views.
- Added plain-language token explanations for cached, input, output, and reasoning tokens, plus a note that provider token counts are directional rather than billing-accurate.

### Thread Reader

- Added **thread elevator summaries** across contracts, projections, title generation, and the sidebar so longer threads can surface a compact, readable summary where a title alone is not enough context.

### Handoff

- Added server-side **handoff jobs** and RPC plumbing so handoff document generation can run as a tracked background workflow instead of blocking the active chat surface.
- Switched chat handoff flows to background branch jobs, keeping the dialog responsive while branch setup and handoff generation continue behind the scenes.

### Terminal

- Added contextual terminal labels and provider icons so terminal tabs now read like the active project or directory instead of generic terminal slots.
- Added **bold drag-and-drop support** for file and folder paths into the terminal, and made dropped paths shell-aware across local and remote sessions so Windows shells, PowerShell, WSL, MSYS, and SSH-backed terminals receive the right format instead of a one-size-fits-all string.
- Added terminal rename overrides and storage-aware refresh handling so terminal labels stay useful even after the underlying workspace, note, or kanban storage root changes.

### Quick Actions

- Generalized the Git actions control into a broader **Quick actions** menu, making room for non-Git actions like Orchestra while preserving the existing Git workflows.

### Remote Access

- Split remote access checks into foreground and background flows so the app can keep the UI responsive while remote execution status continues to resolve in the background.

### Provider Orchestration

- Hardened provider orchestration bridges and OpenCode runtime handling, including safer MCP bridge session behavior, thread-tool response handling, and runtime SDK resolution.

### Agent & Skill Discovery

- Tightened discovery watch-path fallback logic so missing optional provider folders no longer cause broad parent directories to be watched unnecessarily.

### Startup

- Reduced first-turn startup blocking in server bootstrap so new sessions can begin sooner while the rest of the thread plumbing finishes wiring up.

### Desktop

- Cut duplicate desktop runtime payloads from the build pipeline, reducing the packaged app size from about **1.5GB** to about **750MB** while keeping runtime artifacts leaner.
- Unified the macOS open and closed desktop app icons so packaged and running states now stay visually consistent.
- Fixed desktop packaging so bundled native skills are included in generated artifacts.

### Maintenance

- Removed stale remote-access and planning documents that no longer matched the current codebase.
- Split web composer, notes, terminal, and RPC client logic into smaller modules to keep the codebase easier to navigate and maintain.
- Split backend contracts and server helpers into focused modules to reduce file size and keep the server-side architecture easier to reason about.

## v0.1.650 (2 July, 2026)

### Computer Use (Desktop & Browser Automation)

- Computer Use permission dialogs, settings descriptions, and toast notifications now use **platform-aware copy** — the text automatically reflects macOS, Windows, or Linux instead of always saying "macOS". The macOS-specific "System Settings" permission-manager row is hidden on non-mac platforms.

### Thread Reader

- Redesigned the **transcript outline** — click any segment in the dot strip to jump directly to that turn, or double-click to open a full menu of all user turns for quick navigation. Hovering over a segment now shows a label preview tooltip, and each segment's width adapts based on proximity to the cursor and whether it represents the current turn, making it easier to target the right spot.

### Chat Mentions

- Agent and skill mentions in **user message bubbles** are now openable directly from the timeline when a source file can be resolved.
- Mention source resolution is now **ambiguity-safe** — if multiple possible source files match the same mention, bigbud avoids opening the wrong file.

### Orchestration Thread Tools

- Hardened Codex and OpenCode thread-tool wiring with a **dynamic fallback path** for orchestration calls, so rename, archive, status, and computer/browser actions stay bound to the correct thread context even when MCP namespace discovery is unavailable at startup.
- Thread-tools authorization now better separates **caller-thread authentication** from **target-thread status lookup** for `get_status`, while keeping mutation operations strictly scoped.
- Updated generated OpenCode and Pi orchestration bridge sources to emit **runtime-safe JavaScript syntax** in executed bridge files.

### Agent & Skill Discovery

- Discovery now **auto-refreshes live** across all supported provider roots (Codex, Claude, Copilot, Cursor, OpenCode, Pi, Devin, KiloCode, bigbud), so adding, editing, or removing agent/skill files is picked up without restarting the app.
- Added a **periodic fallback discovery rescan** to keep catalogs current even if an underlying filesystem watch event is missed.

### Markdown File Viewer

- Markdown preview in the Files panel now **formats YAML frontmatter** for readable in-app display — `---` delimiters render as horizontal rules, YAML keys are boldened, and indentation (non-breaking spaces) preserves the nested structure so metadata is visible without looking like headings.

### Mobile Remote Companion

- Added a **setup guide link** next to the "Enable mobile remote control" switch in **Settings → Mobile Remote** that opens the documentation at bigbud.app/docs for step-by-step pairing instructions.

## v0.1.649 (2 July, 2026)

### Computer Use (Desktop & Browser Automation)

- Added **Computer Use** — AI agents can now reach beyond the chat and work with your applications, browser, and desktop to navigate pages, fill forms, write emails, book appointments, check your calendar, open apps, take screenshots, click, type, scroll, and carry out other tasks — on macOS, Windows, and Linux.
- **Desktop automation is permission-gated** — requires explicit opt-in from **Settings → AI → Computer Use**, macOS Accessibility and Screen Recording permissions, and `full-access` runtime mode for mutating actions. Read-only actions (capture, list windows, list apps, diagnostics) work in any mode.
- **Designed with safety and security as a foundation** — Dangerous key combos and sensitive text patterns (passwords, API keys, credit card numbers, SSNs) are blocked before reaching the driver. Configurable check-in and action timeout limits are exposed under **Settings → AI → Computer Use**, and desktop/browser targets containing sensitive fields are blocked automatically. The managed runtime installer verifies pinned release checksums on every install.
- **Optimistic background setup** — Enabling Computer Use through the permission dialog or settings toggle now triggers the runtime install asynchronously with toast feedback instead of showing a blocking spinner, while macOS permission prompts continue in parallel.
- **Cross-provider support** — All runtime providers (Codex, Claude, Copilot, OpenCode, Pi, etc.) receive computer-use capability instructions in their context, with the tool surfaced through per-provider bridges.

### Orchestration Thread Tools

- Added a **thread-aware MCP bridge** — agents from any provider can rename threads, archive threads, check thread status, and execute computer/browser actions through a unified internal HTTP API (`/api/internal/thread-tools`) with token-based auth.
- **Per-provider tool bridges** — Copilot receives native SDK `Tool` objects; Codex and Claude use a dynamically generated MCP stdio server; OpenCode uses a local command bridge; Pi uses a coding agent extension. All bridges are set up at session start and torn down on disconnect.
- The server prepends computer-use capability instructions into every provider input turn, telling the agent which surfaces are available and how to use them based on current settings and runtime mode.
- Copilot orchestration tool handlers are now verified to bind to the correct thread when multiple Copilot sessions run concurrently.

### Inline Video Preview

- **Video files now play inline** in the Files panel — `.mp4`, `.webm`, `.mov`, and `.avi` files open with native `<video>` controls instead of launching the external browser.
- **HTTP Range request support** — the file-serving endpoint now handles `Range` headers (including suffix ranges) for partial content delivery (`206 Partial Content`), enabling smooth streaming for video and large files.

### Attachment Previews

- Chat messages now render **image attachments as clickable zoomable previews** and **video attachments as inline players**, served through a new `/attachments/<id>` HTTP route.
- Computer-use screenshots captured during a session are displayed inline in the timeline work entries, persisted as file attachments and served by attachment ID.

### Right Panel

- Pressing `Cmd+W` / `Ctrl+W` now closes the **active right-panel tab** (browser, diff, files, git, kanban, notes, terminal) instead of triggering a system-level close event. Respects terminal focus context.

### Files Panel

- Added **Copy relative path** to file and folder right-click menus in the Files panel, so you can grab a workspace-friendly path without trimming the absolute one by hand.
- Reordered the shared file actions to a more predictable sequence — **Select All**, **Open externally**, **Copy relative path**, then **Copy path** where each action applies.

### File Viewer

- Right-clicking an open file now shows the same file actions directly inside the viewer and on the file name breadcrumb, making it easier to open the file elsewhere or copy its path without going back to the tree.

### Working Indicators

- Refined the "working" state across desktop and mobile with a shimmer treatment on the action verb, so long-running agent turns feel more alive and easier to notice at a glance.

### Annotations

- Simplified the annotation composer to a single neutral **comment** intent — removed the Ask / Context / Fix toggle so every annotation surface (file viewer, terminal, browser element, PDF region) shares the same "Comment on selection" flow.
- Annotation panels now **anchor below the selection** when there's room, flip above if the viewport is tight, and fall back to the previous placement — keeping the composer near the content you're annotating.
- Browser annotation technical details (raw CSS selectors, region coordinates) are now hidden behind a compact chevron-toggle instead of a heavy disclosure block, keeping the default view clean.

### Thread Reader

- Added **native reader-position tracking** — the thread view now tracks the scroll anchor between user turns, keeps a `readerPosition` state, and provides `scrollToMessage` / `scrollToUserTurnAnchor` helpers for programmatic navigation.
- Added a **ThreadReaderOutline** — a dot strip overlaid beside the scrollbar gutter that maps every user turn, with a sidebar-matched jump menu for clicking directly to any turn in the conversation.
- Sending a message now anchors the new user turn with a peek of the previous turn, and user messages get a reduced-motion-aware entrance animation.
- Replaced the Popover-based jump menu with a clipped scroll container capped at 50dvh, matching sidebar thread row typography and keeping the scrollbar inside the rounded menu bounds.

### OpenCode

- Fixed OpenCode orchestration tools so they no longer write helper files into your project folders during a session; the runtime now keeps those temporary tool registrations out of the workspace.
- OpenCode orchestration bridges are now **scoped per thread** — each session registers a uniquely named MCP server and only that thread's rename, archive, status, and computer-use tools are enabled, preventing cross-thread leakage when multiple OpenCode sessions run concurrently.
- Session teardown now disconnects the thread-scoped orchestration MCP bridge cleanly.

### Mobile Remote Companion

- Pairing links now **validate the backend origin** — the mobile companion normalizes the `backend` query parameter and shows a clear error when it is missing or malformed, instead of failing silently mid-exchange.
- **Mobile app URL** settings now include a **bigbud / Local** toggle so you can switch between the hosted companion and your local dev server without hand-editing the URL.
- Fixed default mobile companion URL resolution — the production origin (`https://mobile.bigbud.app`) stays separate from local dev overrides, and tailnet backends still default to the hosted companion when appropriate.

### Desktop

- Fixed **Tailscale Serve** status detection to recognize proxy targets with trailing slashes and reject serve configs pointing at a different backend port.
- Fixed **Copilot CLI** invocation inside the Electron desktop app — the node wrapper now launches via the app executable with `ELECTRON_RUN_AS_NODE` on macOS, Linux, and Windows.
- File access and Computer Use permission dialogs now wait until server config has loaded before appearing, avoiding premature startup prompts.

## v0.1.648 (26 June, 2026)

### Mobile Remote Companion

- Added a standalone **mobile web companion** (`apps/mobile-web`) for steering bigbud from your phone — browse chats and projects, open threads, watch live turns, send prompts, interrupt runs, approve or reject pending actions, inspect diffs, and archive threads without the full desktop shell.
- Pair your phone from **Settings → Mobile Remote**: enable scoped mobile sessions, create a pairing link, and authorize the device in the hosted companion. Sessions are short-lived, scope-limited (`read-only`, `approve-only`, or `thread-control`), and can be revoked immediately from desktop.
- The hosted companion and desktop backend stay intentionally separate — configure the **Mobile app URL** (for example `https://mobile.bigbud.app`) and a reachable **Backend URL** so the phone can pair over the same network or, with **Tailscale Serve**, from another Wi-Fi on your tailnet.
- Added **live message streaming** in the mobile thread view — user and assistant text updates in real time as domain events arrive, with incremental cache updates and streaming markdown rendering so you can follow a turn without leaving the chat.
- Added **project and git context** below the mobile composer on git-backed projects — folder icon with project name on the left and the current branch on the right, aligned with the desktop chat footer.

### Kanban

- Added a **Kanban** right-panel tab after Notes with Backlog, Todo, Ongoing, and Done columns for lightweight task tracking alongside your chats.
- Boards can be **global** or **project-scoped**, with markdown-backed cards and JSON sidecars so they persist across restarts and stay in sync with the filesystem.
- Drag cards between columns or within a column to reorder, drag them into the composer to write, flesh out, or even carry out the task with the agent, manage them from a context menu, and collapse columns when you want a denser view.

<iframe src="https://www.youtube-nocookie.com/embed/R0WvKJjY62Q" title="bigbud: Using bigbud's Kanban board"></iframe>

### Files Panel

- The Files panel now opens images and HTML files in the **Browser** by default, and right-clicking either shows **Open in file viewer**, **Open in browser**, **Open externally**, and **Copy path**.
- Supported files and external directories can now open inside bigbud even when they live outside the current project or worktree; the panel temporarily roots itself to that path and shows the full absolute path in the header.
- Fixed stale file trees and previews after workspace changes by broadening directory refreshes, keeping subscriptions stable during reloads, and waiting briefly before reloading changed previews so saved content is on disk first.

### Thread References

- Added drag-and-drop thread references — drag a thread from the sidebar into the composer to attach it as context. The server resolves the referenced thread at send time, inlines its full transcript inside an `<attached_threads>` block, and strips thread references from the provider attachment list.
- Thread references are deduplicated by thread ID, shown with a dedicated `MessageSquare` chip in the composer and message timeline, and the timeline chips are now clickable so you can jump straight to the referenced thread.
- Referenced threads are not just passive context: you can ask the agent to inspect them and act on them, including renaming the referenced thread when needed.
- Excluded thread-reference metadata from title and branch-name generation, and added a server-side `exportThreadContext` RPC behind the sidebar **Copy path** action without exposing an editable file to the agent.

<iframe src="https://www.youtube-nocookie.com/embed/Y6cBo1jKA24" title="bigbud: Thread-aware agents — drag & drop threads into AI context"></iframe>

### Notes

- Note filenames are now stable — new notes use a creation-time datetime stem (for example `2026-06-23-14-30-00.md`) instead of the H1 title, so editing a note no longer renames the file or changes its `noteId`. Existing notes keep their current filenames, and display titles still come from content.
- Fixed note and file path references dragged into the composer so the AI now receives the actual file contents as a proper attachment instead of just the raw path text.
- Improved note readability and visual consistency: preview headings now match the markdown file viewer hierarchy, and edit mode now uses the same background treatment as the raw markdown viewer.

<iframe src="https://www.youtube-nocookie.com/embed/DPceRqM3Sis" title="bigbud: Writing notes like a Pro"></iframe>

### Terminal

- Added **Annotate selection** to the terminal text-selection menu alongside **Add to chat**, using the same Ask / Context / Fix composer flow already available in the file viewer, diff panel, and browser.
- Fixed terminal refitting on panel resize so wrapped lines reflow correctly after sidebar and layout changes.

### Observability

- Provider event logs in `~/.bigbud/{userdata,dev}/logs/provider/` are now development-only, so production builds no longer accumulate verbose native and canonical trace logs on disk.
- On startup, provider log files older than 7 days are automatically pruned from both runtime profiles.

### Right Panel

- Fixed desktop drag-region issues that made right-panel menus, popovers, and draggable tab wrappers partially unclickable over the Git, Terminal, and Files headers.

### Desktop

- Local and development desktop builds now use a distinct inverted bigbud icon so you can tell dev and packaged installs apart at a glance.

## v0.1.646 (20 June, 2026)

### Teach Skill

- Introduced the curated native **teach** skill (by [mattpocockuk](https://x.com/mattpocockuk)) — type `/skills teach` followed by a topic (like "photography" or "budgeting") to start a guided, multi-session learning journey that saves your progress and picks up where you left off.
- Each subject you learn gets its own project folder under `<default-chat-folder>/bigbud-learn/`, keeping missions, lessons, and reference materials organised so you can switch between topics without losing your place.
- Added a **Learning projects** section in Settings that shows all active projects and their locations, with a button to open the learning folder in your file manager.

### Automations

- Added **Automations** — schedule recurring AI work on any thread using cron expressions, accessible from the sidebar action row or the dedicated `/automations` list page, with a floating composer for creating new schedules.
- Each automation has its own detail page for editing the schedule, prompt, and target thread, with pause, resume, delete, and **Run now** controls that surface success and error toasts.
- Scheduled and manual runs execute through the same orchestration flow as chat turns, appear in the target thread's timeline, and maintain an inspectable run history on the detail page.
- The background scheduler tracks runs atomically, reconciles stale work on startup, and completes runs from provider terminal events — navigating to an automation page closes the right panel and restores your chat thread when you leave.

### Browser and PDF Preview

- Added support for opening workspace PDF files in the Browser's native PDF viewer, so opening a `.pdf` from the Files panel or an internal file link now uses the browser's built-in PDF rendering instead of treating it like a text file.
- Desktop PDF preview now uses the browser's native PDF viewer directly for better compatibility across supported platforms.
- Multiple PDF files can now be opened in the Browser at once, up to the existing five-tab limit, without closing the current document.
- Added PDF region annotations in the Browser, with tightly cropped captures that keep the selected area as the primary focus while still allowing broader document context when it helps.

### Git Panel

- Clicking a changed file path in the Git panel **Changes** list or diff header now opens that file in the Files panel viewer, matching the behavior already available from the Diff tab.
- Right-click a changed file in the Changes list to copy its full path or just the filename — useful when you need to paste a file path into a terminal or a search.
- Right-click a commit in the History view to copy its SHA, subject, tags, author, or body — no more reaching for the terminal to grab a commit identifier.
- Made commit details, patch content, and file paths selectable across the Git panel for easier copying of text.
- Added keyboard navigation (Enter and Space) and visible focus rings to Git panel items for a more accessible keyboard-driven workflow.

### Diff Panel

- Added right-click code annotation in the Diff panel — select lines in a diff view, choose **Annotate selection** from the context menu, and drop a code annotation chip straight into the composer, matching the annotation flow already available in the Files panel.

### Sidebar

- Consolidated **New chat**, **Search**, and **Automations** into a single action palette at the top of the sidebar, replacing scattered shortcuts with one coherent column.
- Hovering a sidebar action hides the icon and label and shows only the keyboard shortcut centered in the row for easier reading in the compact layout.
- Re-enabled the sidebar hover-and-scroll scrollbar overlay for long thread lists, and restored the compose button next to the Chats section header alongside the sort menu.
- Thread status is now communicated through the provider icon alone — breathing animation while working, green on success, amber during compaction, red on errors, muted grey when idle — replacing the old "Completed" text pill.
- Fixed Pi agent threads losing the blue breathing animation mid-loop — the client no longer treats in-progress Pi session updates as stale once an assistant message has landed, so the provider icon stays animated until the agent actually finishes.

### Files Panel

- Fixed the Files panel tree so it refreshes when folders are created, deleted, renamed, or converted between files and directories, removing the need for a manual reload after nested workspace changes.

### File Viewer

- Added a **Raw | Preview** toggle for markdown files in the Files panel viewer, placed near the close button so you can switch between source and rendered markdown without leaving the panel.
- Preview mode still supports code annotations — select text, right-click, and add an annotation chip to the composer the same way you can in raw view.

### Notifications and Thread State

- Fixed completion toasts so they fire only after the thread has fully settled, preventing premature "done" notifications while the assistant message is still being written.
- Fixed approval dialogs getting stuck open when the provider returns a non-stale error (like a missing session) — failures now dismiss the dialog and re-enable the buttons instead of leaving you with a permanently disabled prompt.
- Added a 15-second timeout on approval response calls so buttons never stay disabled indefinitely if the connection hangs.

### Reliability

- Fixed Pi multi-turn agent loops being marked complete mid-loop — intermediate turns no longer emit a premature completion event, so long-running agent sessions stay in the "running" state until the agent actually finishes.
- Hardened directory watching so the Files panel stays in sync with the underlying workspace even when the operating system reports a change indirectly, such as a new folder created inside another open folder.

### Settings

- Stopped file-access settings from re-triggering macOS privacy prompts — saving your folder preference no longer probes protected directories and reopens the system permission dialog.

### Providers

- Raised the minimum supported Codex CLI version from `0.37.0` to `0.100.0` to match modern `codex app-server` capabilities used for live model discovery and session runtime.

### Relative Time

- Removed the redundant "ago" suffix from relative time labels across the app (Git commit timestamps, provider "last checked" footers, and similar), yielding tighter labels like `2m` and `1h` that match the convention used by GitHub and most modern tooling.

### Annotations

- Softened annotation composer focus styles to match the chat composer's subtle border-only treatment, and made the working-indicator pill background transparent so the spinner sits cleanly over the conversation.

### Marketing

- Updated changelog page SEO title and description copy on the marketing site.

## v0.1.645 (15 June, 2026)

### Introducing bigbud Curated Native Skills

- bigbud now ships with a curated library of **native skills** baked right into the app under `.bigbud/skills/`, auto-discovered the moment you launch bigbud, with no setup, no configuration, and no extra install required. Kicking off the library: `handoff`, a skill for compacting the current conversation into a clean handoff document for a fresh agent (by [mattpocockuk](https://x.com/mattpocockuk)), and `git-commit`, a skill for writing well-formatted, review-friendly commit messages.
- These bundled skills are surfaced through the `/skills` slash command and the agent/skill picker, tagged with a dedicated `bigbud` discovery label that keeps them clearly separate from the runtime providers like Codex, Claude, and OpenCode that power your AI sessions.
- This is just the start: `.bigbud/skills/` is now the canonical home for skills that feel native to bigbud, and more curated skills are on the way.

### Git Menu

- Replaced the toolbar's quick-action buttons and GitHub PR dropdown with a single Git icon that adapts to repository state, showing all available actions — Init, Commit, Push, Pull, Fetch, Discard changes, View changes, and View history — in one compact menu.
- Leaving the commit message blank in the commit dialog now auto-generates the message using the bigbud curated native `git-commit` skill, so the result follows bigbud's commit conventions — past-tense verbs, a clear subject line, and a descriptive body.
- Auto-generated commit messages work across all providers — Codex, Claude, and Copilot included — so the bundled `git-commit` skill generates messages no matter which provider powers your session.
- Added git fetch and discard-changes actions with a confirmation dialog before discarding, so you can sync remote changes and clean up working-tree changes without leaving the app.
- View history and View changes now open the Git panel to the requested view instead of blindly toggling it, and re-selecting the same view when it is already open closes it — giving you predictable navigation.

### Provider Switching

- Switching providers mid-thread now opens a choice dialog instead of silently branching, so you decide how the new provider thread starts.
- Choose **Start with handoff summary** to run the curated bigbud `handoff` skill on the current thread, then branch into the new provider with only that summary as context. The summary lands as a clear assistant message, giving the new provider the distilled state without dragging the entire conversation history along.
- Choose **Continue with conversation context** to keep today's behavior: copy the existing conversation into the new branch unchanged.
- The handoff option is the default, because switching providers is exactly the kind of moment where a clean, compact handoff saves tokens and keeps the new session focused.

### Context Window Recovery

- The context-window warning banner and the composer context-meter popover now surface actionable **Use handoff** and **Compact** buttons when you cross the configured warning threshold, so you do not have to remember the slash commands yourself.
- **Use handoff** inserts and sends `/skills handoff` in one step, kicking off the curated handoff skill to compact your conversation.
- **Compact** inserts and sends `/compact` in one step, triggering the provider's own context compaction.
- Buttons only appear when the action is actually available for the current provider and project, so the UI stays honest and never promises something it cannot do.

### Settings

- Added a "Changelog" button in Settings → About that opens the bigbud changelog directly in the in-app browser, so you can see what's changed without leaving the app.

### Notebook Preview

- Fixed notebook preview cell widths so code and markdown cells size independently — code cells share a consistent width based on the widest cell, and markdown cells wrap cleanly at the viewport width. This fixes text bleeding on smaller windows.

### Right Panel

- Reduced the right panel tab width so more tabs stay visible without overflowing the tab strip, especially on smaller screens.

### Maintainability

- Replaced array-index React keys with stable content-derived identifiers in the notebook preview cells, removing a React key warning and making cell rendering more robust during re-renders.
- Aligned git status error handling with the broader Effect codebase conventions, cleaning up a TypeScript advisory for tighter type-checking across the git layer.

### File Annotation

- The annotation composer in the file preview now appears right next to the selected lines — 8px above or below — instead of sticking to the bottom of the file, keeping your selected code visible while you write a note.
- Updated the file annotation panel to match the browser annotation panel's visual style, with the title and submit button label changing based on the selected intent ("Add to chat", "Add as context", or "Add task") and a 420px base width.
- Set a 452px minimum width for the file preview so the annotation card always has room to render at its full size.

## v0.1.643 (12 June, 2026)

### New AI Providers

- Added two new AI coding assistant providers: **Devin**, powered by Devin's CLI in ACP mode, and **KiloCode**, powered by the KiloCode CLI and sharing the OpenCode SDK infrastructure — both joining Codex, Claude, Copilot, and OpenCode.
- Both handle authentication through their own CLI credentials outside the app, so no separate login flow is needed inside bigbud.
- Devin offers an ACP-based session runtime with configurable model selection; KiloCode supports Claude Sonnet, Haiku, and Opus models with reasoning support, plus any custom models from its providers system.
- Fixed a bug where warning or error states on a provider would silently switch you to Codex — now the app shows them explicitly. Refactored the OpenCode event pipeline to be provider-aware throughout, preventing sessions from switching provider after the first message and enabling reliable multi-provider operation.

### Notebook Preview in Files Panel

- Added support for viewing Jupyter notebook (.ipynb) files directly in the Files panel, so you can browse notebook content — including code, markdown, and output cells — without opening a separate editor.
- Code cells are syntax-highlighted in the same style as regular code files, and markdown cells reuse the app's existing markdown renderer for consistent styling and file-link handling.
- All notebook outputs — plain text, HTML, images, SVG graphics, stream output, and error tracebacks — are rendered inline, so you can read the full notebook in one view without switching tools.
- Notebook cells support the same annotation flow as regular code files: right-click to select a range, add a note, and send it to the AI with the notebook path and line references.

### Right Panel Tab Reordering

- Added drag-and-drop reordering for right panel tabs, so you can rearrange Browser, Files, Git, Terminal, Diff, and Notes tabs into whatever order suits your workflow.

### Context Window Warning Threshold

- Added a configurable threshold setting under Settings → Notifications that lets you adjust when the context window warning appears (default 120k, range 60k–1M tokens), replacing the previously hardcoded 120k limit.
- The context window meter and warning banner both update reactively when you change the threshold, so you get immediate feedback on how your setting affects the display.

### Sidebar Thread Status Icons

- Replaced the sidebar activity dot with a monochrome provider icon that communicates thread state at a glance: blue while the AI is working, amber during compaction, red on errors, and muted grey when idle.

### Git Panel Enhancements

- Added a vertical resize handle between the commit details header and the diff viewer in the Git history panel, letting you adjust how much space the commit message and file changes each get — defaults to a 1/3–2/3 split.
- Fixed the changes view's diff viewer so it scrolls vertically and horizontally when content overflows, matching the scrolling behavior that already worked in the history view.

### Composer

- Added a search bar to the + button → "Call agent" and "Use skill" picker dropdowns, so you can type to find the agent or skill you want — matching the existing search experience from the /agents and /skills slash commands.

## v0.1.642 (9 June, 2026)

### Git Panel and Repo History

- Added a dedicated Git tab in the right panel with separate `Changes` and `History` views, so you can inspect your repository state without leaving the app.
- Git history now shows the author, relative time, pushed state, and older commits as you scroll, making the timeline easier to scan without hitting a hard cutoff.
- Updated the Git changes view to handle real working-tree review better: `mod+g` now toggles the panel like other tools, large change lists reveal more files as you scroll, changed files can be dragged into the composer, and added or deleted file diffs render more reliably.

### Notes Panel and File Annotations

- Added a Notes panel in the right panel where you can create, edit, and manage plain-text notes stored on your filesystem, organised by project or as global notes, with auto-save (300ms debounce) and polling-based refresh so changes from the AI or other tools are picked up automatically.
- Notes support an edit/preview mode, letting you write or review content before saving, and each note includes its absolute path so the AI can read and modify the file directly when you reference it in a message.
- Added the ability to annotate any file in the preview viewer with a two-step flow: right-click to select a range, then choose an intent (Ask, Context, or Fix) and write your comment — this works for both code files and notes, replacing the previous browser-only annotation model.
- Fixed annotations in preview mode so selection mismatches between rendered text and raw markdown no longer silently fail — they fall back to annotating the first line instead.
- Renamed the annotation attachment taxonomy so browser and file annotations are clearly separated in the codebase, reducing the chance of annotation conflicts in the composer.
- Extracted a shared `BaseMarkdown` component from the chat markdown renderer with configurable line-break preservation, so the notes preview and chat messages each get the right rendering behaviour without duplicating the highlight, copy, and link-handling logic.

### Workspace Search Across Both Palettes

- Added workspace file name and path search to the command palette, so you can quickly jump to files from the active workspace without leaving the keyboard flow.
- Added workspace file content search to the search palette, including line and column metadata, so `mod+f` can now locate matching text inside project files instead of only searching chat content.
- Updated both palettes to reuse the existing file-open flow and added see-more pagination, keeping results relevant while letting previewable files open directly inside bigbud's Files panel.

### Shortcut Reorganization and Open Project

- Reorganized the default keybindings to make room for new commands: `mod+shift+n` now toggles the Notes panel, `mod+alt+n` creates a new local chat, `mod+o` opens a folder as a project, and `mod+shift+o` opens the favourite editor — the new thread shortcut is now `mod+n` only, streamlined to a single chord.
- Added an `Open Project` command bound to `mod+o` that opens your system folder picker and creates a new project from any directory, making it easy to start working in a different codebase without going through the project manager.
- Added `notes.toggle` and `project.open` to the keybinding registry and models, and wired both into the global shortcut handler with proper terminal-focus gating, so they are reliable and consistently documented.
- Updated the right-panel launcher and tab strip to show the Notes shortcut label alongside the other tool shortcuts.

### Composer Slash Commands and Discovery Search

- Slash commands no longer need to be typed at the very start of a prompt. Commands like `/model`, `/agents`, `/skills`, and provider-specific slash actions now work from anywhere within the active line while still ignoring slashes inside URLs and paths.
- Added a search bar to the `/agents`, `/skills`, and `/model` discovery menus, making large agent, skill, and model lists easier to browse.
- Grouped discovery results under clear `Agents`, `Skills`, and `Models` headings and fixed the search row so clicking anywhere inside it focuses the input.

### Browser Tabs and Navigation History

- Added support for up to five browser tabs in the right panel, so you can keep several pages open and switch between them without losing your place.
- Updated browser tabs to show the current page title when available, with a hostname fallback and hover label for long names, making it easier to recognize each page at a glance.
- Increased saved browser address history from 10 to 20 entries, giving the address bar more useful recent-page suggestions.

### Context Window Warning Threshold

- Added a visual warning indicator to the composer context window meter when token usage reaches 120k — the progress ring and percentage text switch to a warning color (amber) so you can see at a glance when you are approaching the limit.
- Hovering the meter now shows a danger-style alert inside the tooltip explaining that some models may start deteriorating past 120k tokens, with a suggestion to use the handoff skill or the `/compact` command.

### Browser Annotation Safety and Fallbacks

- Hardened browser annotation handling so malformed runtime payloads no longer crash the app when comments, page metadata, element metadata, or viewport fields are missing or incomplete.
- Updated composer annotation previews and prompt-building logic to use safe fallbacks when browser annotations do not include selectors or other expected fields.

### Right Panel Shortcuts and Launcher

- Added a dedicated `mod+t` shortcut for opening the right-panel new-tab launcher, so you can jump straight into Browser, Files, Terminal, Diff, or Git without reaching for the mouse.
- Updated the right-panel launcher and tab menu ordering so Git sits alongside the other repo tools in a more predictable spot.

### Maintainability

- Enforced a hard 400-line limit for non-test TypeScript source files and a 500-line cap for test files, and split several oversized test files across the codebase to comply — keeping the codebase easier to navigate and reducing merge conflicts from large file changes.
- Removed leftover `.plans` documentation files and added placeholder test-data fixtures to keep the test infrastructure self-contained.

## v0.1.641 (4 June, 2026)

### Files Panel Live Directory Watching for Local Workspaces

- Replaced Files panel polling with scoped live directory watching so the root and currently expanded folders refresh automatically when workspace files or folders change, backed by debounced `fs.watch` events on the server and a new WebSocket subscription across the contracts layer, server RPC handlers, and web client.
- The new live watcher now supports both project roots and default chat folders like `~/Documents`, so omitting `relativePath` correctly watches the normalized workspace root instead of falling through the strict relative-path resolver.
- Updated the Files panel rendering to keep cached directory entries visible during live refreshes, eliminating flicker while watched root and expanded folders update in the background.
- Extended the same live directory-watching pattern to the file preview viewer, so open files now refresh automatically when their parent directory changes without flickering during background reloads.

### Right Panel Refactoring and Shared Host

- Consolidated the right panel into a shared host component that owns the tab strip, so all tools (Browser, Files, Terminal, Diff) open as tabs in one consistent panel instead of separate floating sheets.
- Decoupled the right panel tab coordination from the diff panel by extracting tab selection state into a generic hook and removing the diff panel's direct dependency on route-level tab state.
- Redesigned the right panel tab strip with improved visual hierarchy — the active tab uses a stronger foreground and background tint, inactive tabs are visually flattened, and the close button now sits inside the tab hover state instead of at the panel edge.
- Removed all legacy route-mounted diff panel code (`DiffPanelSheet`, `DeferredDiffPanel`), the `useMediaQuery` responsive variant that selected between them, and the `hasOpenedDiff` flag that tracked first-open state. The diff panel now renders exclusively inside the shared right-panel host tab.

### Terminal Output Batching and Scroll Stability

- Server-side PTY output is now batched before sending to the client, coalescing rapid sequential writes into a single message to reduce CPU churn and network overhead during heavy streaming.
- Client-side terminal writes are batched at the composable level so rapid output events (common during AI streaming) are applied in a single render pass instead of dozens of individual ones, eliminating intermediate flicker and scrolling jank.
- Terminal drawer resize events are deduplicated on the client to avoid redundant layout recalculations, and a retry mechanism handles edge cases on very small viewports where the resize might not take effect immediately.

### Prompt Queue Thread Affinity

- Fixed a bug where prompts queued while a thread was still running would follow the user when they navigated to a different thread — the queue state is now keyed by `threadId`, and any pending `requestAnimationFrame` callback is cancelled on thread switch or unmount. This means a queue prompt stays attached to its original thread, never auto-sends in the wrong conversation, and remains waiting in the composer when you navigate back.

### Panel and Drawer Transition Smoothing

- Left sidebar, right panel, and terminal drawer now animate with a smoother motion curve for all open and close transitions.

### Route Helper File Renaming

- Renamed `__root.bootstrap.tsx`, `__root.logic.tsx`, and `__root.recovery.ts` to `-__root.bootstrap.tsx`, `-__root.logic.tsx`, and `-__root.recovery.ts` following TanStack Router's ignore convention (files prefixed with `-` are excluded from route detection). This eliminates the startup warnings about non-route helper files not exporting a Route.

## v0.1.640 (3 June, 2026)

### Right Panel Toggle, State Persistence, and Shortcut

- Replaced the right-panel dropdown launcher with a single toggle button that opens and closes the panel via `alt+mod+b`, with the shortcut label shown in the tooltip.
- Right panel now remembers its active tab when closed — reopening restores the exact same view (Browser, Files, Terminal, or Diff) instead of resetting to the launcher.
- Added an empty-state launcher grid with four cards (Browser, Files, Terminal, Diff) that shows when the panel is empty or first opened, each card displaying its icon, description, and keyboard shortcut label.
- Added Diff as an openable tab in the `+` panel tab menu alongside Browser, Files, and Terminal.
- Fixed the `alt+mod+b` shortcut not firing on macOS, where the Option modifier changes `KeyboardEvent.key` for letter keys, by adding a code-based fallback in the keybinding matcher.

## v0.1.639 (2 June, 2026)

### Browse and Preview Files Without Leaving the App

- Added a file browser panel so you can explore your project's folders and files right inside the app — just open it from the toolbar, click through directories, and drag any file directly into your message to share it with the AI.
- When you click a file in the browser, its contents now appear in a preview pane with color-coded syntax highlighting, so you can quickly scan code without opening a separate editor.
- Double-click any file to open it — code files (TypeScript, Rust, Python, Markdown, etc.) go straight to your preferred code editor, while PDFs, images, and documents open with your system's default app.
- Dragging a file from the browser into your message now tells the AI where that file lives in your project, so it can read and work with the right file without you having to explain the path manually.

### Annotations Beyond the Browser

- Annotations are no longer limited to browser screenshots — you can now annotate code files too. Select a piece of code in the preview pane and add a note explaining what you want changed, and the AI will see both the code and your instruction when you send the message.
- This works alongside the existing browser annotations, giving you one consistent way to point the AI at exactly what you mean, whether it's a visual element on a page or a line of code.

### Visual Feedback for Ongoing Work

- Added a subtle animated indicator that shows up when long-running operations are in progress, so you always know the app is busy working on something — no more wondering if your action went through.

### Packaging and Distribution

- Updated the project homepage across the board to `bigbud.app`.
- Fixed Linux `.deb` package metadata so it installs cleanly on Debian-based distributions.
- Improved the Linux packaging pipeline to handle edge cases in Electron's build process more gracefully.

### Plan Sidebar and Chat Improvements

- The plan sidebar now shows active tasks in a more compact layout, so you can see what the AI is implementing at a glance without scrolling.
- Tuned the chat view so new content scrolling into view feels smoother and more natural as responses stream in.
- Stabilized long-thread chat scrolling while responses are still streaming by keeping the active turn, recent completed turns, and expanded work rows mounted before virtualizing older history, which prevents older rows from disappearing as the timeline boundary moves.

### Right Panel Launcher and Tabs

- Consolidated the right-panel entry points into a single launcher so browser, files, terminal, and side chat are opened from one place instead of separate header buttons.
- Added a tab strip for the right panel so browser, files, and terminal can stay available as distinct views while you switch between them from the same workspace area.

### Right Panel Tab Polish

- Aligned the right-panel divider and tab strip with the main chat line so the header rhythm stays consistent across the layout.
- Moved the close action into the tab hover state and removed the extra close button from the panel body to keep the tab controls cleaner.

### Chat File Paths Open In App

- Clicking a supported file path in chat now opens that file in bigbud's own file viewer instead of immediately jumping out to your editor, so reading referenced code stays inside the app when possible.
- Right-clicking a supported chat file path now gives you both `Open in file viewer` and `Open externally`, while unsupported files still fall back to your usual external app or editor.
- When a chat file path includes a line reference like `:16` or `:16:23`, the in-app viewer now opens the file and scrolls to the referenced line as a best-effort target, while external open remains available when you want exact editor positioning.

### Browser Reload Actions

- Changed the desktop View menu reload shortcuts so they target the embedded browser panel instead of reloading the whole app window.
- Added a cache-bypass reload path for the browser panel, and made background browser tabs activate first before they reload so the command still works when the panel is hidden.

### Editor Detection and Windsurf Support

- Added app-aware editor detection so bigbud can discover installed code editors (VS Code, Cursor, Windsurf, Zed, etc.) on your system instead of relying on a single configured editor path.
- Added Windsurf to the editor picker with the real Windsurf app icon for easy identification.
- When you open a file via double-click or chat path, the app now routes to the best available editor automatically.

### Terminal Panel Independence

- Split terminal panel sessions from the drawer terminal so the right-panel terminal now maintains its own session independent of the bottom drawer terminal, letting you run separate commands in each without interference.

## v0.1.638 (31 May, 2026)

### Prompt Queue

- Added a prompt queue system that queues up to 5 follow-up prompts while the AI is still processing, with per-item remove, auto-flush when the turn completes, and a "Send now" button to interrupt the current turn.
- Integrated the prompt queue into a consolidated composer header (approvals, plan follow-up, prompt queue) to keep the composer UX consistent and maintainable.

### Linux Desktop Reliability

- Hardened the Linux desktop runtime to better survive GPU crashes and degraded Electron startup conditions without going silent.
- Fixed AppImage startup edge cases (including restart deadlocks) and tightened packaging verification to reduce broken releases.
- Improved Linux distribution coverage by locking builds to `ubuntu-22.04` and adding a `.deb` fallback.

### Search Palette Overhaul

- Expanded search to match against all messages within a thread (not just titles), added cross-thread message search across every thread grouped by "In this thread" vs "Messages in other threads", with debounced input (200ms) and auto-scroll to the matching message on selection.
- Extracted search matching logic into a testable module with focused unit coverage and removed the `mod+shift+f` search toggle from chat keybindings (search is now accessed exclusively through the command palette).

### Document and URL Attachment Extraction

- Added shared attachment extraction for PDF, DOCX, PPTX, and XLSX files with OCR fallbacks for images and scanned PDFs, and added a `server.readDocumentUrl` RPC backed by a remote URL reader with arXiv/IACR normalization — so uploaded documents and links are readable regardless of format.
- Added a "Read document or URL" dialog in the composer with multi-file staging and per-file removal; provider prompt assembly now appends OCR text as supplemental context while keeping original images intact.

### Pi Provider Windows Shell Safety

- Added `shell: true` on Windows for local Pi RPC process spawns to resolve CVE-2024-27980 EINVAL errors, with a `killPiChild` helper using `taskkill /T /F` to avoid orphaned process trees, and expanded tests from 1 to 7 covering shell behavior and stop semantics.
- Centralized the Windows shell logic into `Cli.ts` with reusable `shouldUseWindowsPiShell()` and `quoteWindowsPiShellCommand()` helpers, replaced duplicated inline `shell: process.platform === "win32"` checks, and added path-with-spaces quoting to prevent truncation when `.cmd` paths contain spaces.
- Extracted `describePiExit()` and `isPiRpcResponse()` into companion modules (`RpcProcess.errors.ts`, `RpcProcess.message.ts`) to keep `RpcProcess.ts` under the 400-line limit, and added regression tests for quoted space-in-path `.cmd` and shell-free `.exe` paths on Windows.
- Integrated upstream relay worker fixes from the codex relay-managed-tunnels-auth-infra branch, including secret binding preservation, HTTP trace export, and simplified observability configuration.

### Sidebar and Layout Polish

- Refined sidebar accordion layout and spacing for a more consistent, less cramped appearance.
- Tuned shared Input and Textarea focus styling to remove the overly shiny halo.
- Reduced resize-time “white bar” flashes by explicitly setting renderer root backgrounds and syncing the Electron `BrowserWindow` background color with the active light/dark theme.

- Added focused Vitest coverage for document extraction (OCR, office, URL), Pi RPC process shell and path-quoting regression tests, and sidebar/layout UI behavior.

## v0.1.637 (29 May, 2026)

### Linux Desktop Reliability

- Overhauled the desktop runtime to survive GPU crashes, missing Electron files, and rough startup conditions without going silent. The app tracks GPU process failures and automatically disables hardware acceleration on the next launch so you are not stuck in a crash loop.
- Fixed a launch deadlock where AppImage backend restarts could re-enter the outer AppImage runtime instead of the in-image executable, and added an after-extract hook that copies critical Electron binaries into the packaged app when electron-builder drops them.
- Locked Linux builds to `ubuntu-22.04` for broader AppImage compatibility, added a `.deb` package as a fallback, and wired up a verification pipeline that checks runtime files and smoke-tests the packaged backend before release.

### Desktop Crash Safety

- Added uncaught exception and rejection handlers so the main process logs what went wrong and shows a dialog instead of disappearing. Pipe errors from a dying backend child (ECONNRESET, EPIPE) are now swallowed gracefully instead of taking down the whole app.

### Provider Model Discovery

- Switched Claude and Codex from hardcoded model lists to live discovery from `claude query` and `codex app-server` at startup, so new models appear without waiting for a client update. Bumped the Codex default from `gpt-5.3-codex` to `gpt-5.5`.
- Replaced PIs inline provider name map with a shared normaliser that resolves aliases like `open-ai` → OpenAI and `google_gemini` → Google consistently across all providers.

### CI and Build Tooling

- Pinned `electron-builder` resolution to the local package before falling back to bunx for reproducible CI builds. Re-enabled the typecheck step in the release workflow.
- Skipped AppImage smoke tests in headless CI environments and fixed an `afterExtract.cjs` type check that broke on electron-builder versions that pass platform as a string.

## v0.1.643 (12 June, 2026)

### New AI Providers

- Added two new AI coding assistant providers: **Devin**, powered by Devin's CLI in ACP mode, and **KiloCode**, powered by the KiloCode CLI and sharing the OpenCode SDK infrastructure — both joining Codex, Claude, Copilot, and OpenCode.
- Both handle authentication through their own CLI credentials outside the app, so no separate login flow is needed inside bigbud.
- Devin offers an ACP-based session runtime with configurable model selection; KiloCode supports Claude Sonnet, Haiku, and Opus models with reasoning support, plus any custom models from its providers system.
- Fixed a bug where warning or error states on a provider would silently switch you to Codex — now the app shows them explicitly. Refactored the OpenCode event pipeline to be provider-aware throughout, preventing sessions from switching provider after the first message and enabling reliable multi-provider operation.

### Notebook Preview in Files Panel

- Added support for viewing Jupyter notebook (.ipynb) files directly in the Files panel, so you can browse notebook content — including code, markdown, and output cells — without opening a separate editor.
- Code cells are syntax-highlighted in the same style as regular code files, and markdown cells reuse the app's existing markdown renderer for consistent styling and file-link handling.
- All notebook outputs — plain text, HTML, images, SVG graphics, stream output, and error tracebacks — are rendered inline, so you can read the full notebook in one view without switching tools.
- Notebook cells support the same annotation flow as regular code files: right-click to select a range, add a note, and send it to the AI with the notebook path and line references.

### Right Panel Tab Reordering

- Added drag-and-drop reordering for right panel tabs, so you can rearrange Browser, Files, Git, Terminal, Diff, and Notes tabs into whatever order suits your workflow.

### Context Window Warning Threshold

- Added a configurable threshold setting under Settings → Notifications that lets you adjust when the context window warning appears (default 120k, range 60k–1M tokens), replacing the previously hardcoded 120k limit.
- The context window meter and warning banner both update reactively when you change the threshold, so you get immediate feedback on how your setting affects the display.

### Sidebar Thread Status Icons

- Replaced the sidebar activity dot with a monochrome provider icon that communicates thread state at a glance: blue while the AI is working, amber during compaction, red on errors, and muted grey when idle.

### Git Panel Enhancements

- Added a vertical resize handle between the commit details header and the diff viewer in the Git history panel, letting you adjust how much space the commit message and file changes each get — defaults to a 1/3–2/3 split.
- Fixed the changes view's diff viewer so it scrolls vertically and horizontally when content overflows, matching the scrolling behavior that already worked in the history view.

### Composer

- Added a search bar to the + button → "Call agent" and "Use skill" picker dropdowns, so you can type to find the agent or skill you want — matching the existing search experience from the /agents and /skills slash commands.

## v0.1.642 (9 June, 2026)

### Git Panel and Repo History

- Added a dedicated Git tab in the right panel with separate `Changes` and `History` views, so you can inspect your repository state without leaving the app.
- Git history now shows the author, relative time, pushed state, and older commits as you scroll, making the timeline easier to scan without hitting a hard cutoff.
- Updated the Git changes view to handle real working-tree review better: `mod+g` now toggles the panel like other tools, large change lists reveal more files as you scroll, changed files can be dragged into the composer, and added or deleted file diffs render more reliably.

### Notes Panel and File Annotations

- Added a Notes panel in the right panel where you can create, edit, and manage plain-text notes stored on your filesystem, organised by project or as global notes, with auto-save (300ms debounce) and polling-based refresh so changes from the AI or other tools are picked up automatically.
- Notes support an edit/preview mode, letting you write or review content before saving, and each note includes its absolute path so the AI can read and modify the file directly when you reference it in a message.
- Added the ability to annotate any file in the preview viewer with a two-step flow: right-click to select a range, then choose an intent (Ask, Context, or Fix) and write your comment — this works for both code files and notes, replacing the previous browser-only annotation model.
- Fixed annotations in preview mode so selection mismatches between rendered text and raw markdown no longer silently fail — they fall back to annotating the first line instead.
- Renamed the annotation attachment taxonomy so browser and file annotations are clearly separated in the codebase, reducing the chance of annotation conflicts in the composer.
- Extracted a shared `BaseMarkdown` component from the chat markdown renderer with configurable line-break preservation, so the notes preview and chat messages each get the right rendering behaviour without duplicating the highlight, copy, and link-handling logic.

### Workspace Search Across Both Palettes

- Added workspace file name and path search to the command palette, so you can quickly jump to files from the active workspace without leaving the keyboard flow.
- Added workspace file content search to the search palette, including line and column metadata, so `mod+f` can now locate matching text inside project files instead of only searching chat content.
- Updated both palettes to reuse the existing file-open flow and added see-more pagination, keeping results relevant while letting previewable files open directly inside bigbud's Files panel.

### Shortcut Reorganization and Open Project

- Reorganized the default keybindings to make room for new commands: `mod+shift+n` now toggles the Notes panel, `mod+alt+n` creates a new local chat, `mod+o` opens a folder as a project, and `mod+shift+o` opens the favourite editor — the new thread shortcut is now `mod+n` only, streamlined to a single chord.
- Added an `Open Project` command bound to `mod+o` that opens your system folder picker and creates a new project from any directory, making it easy to start working in a different codebase without going through the project manager.
- Added `notes.toggle` and `project.open` to the keybinding registry and models, and wired both into the global shortcut handler with proper terminal-focus gating, so they are reliable and consistently documented.
- Updated the right-panel launcher and tab strip to show the Notes shortcut label alongside the other tool shortcuts.

### Composer Slash Commands and Discovery Search

- Slash commands no longer need to be typed at the very start of a prompt. Commands like `/model`, `/agents`, `/skills`, and provider-specific slash actions now work from anywhere within the active line while still ignoring slashes inside URLs and paths.
- Added a search bar to the `/agents`, `/skills`, and `/model` discovery menus, making large agent, skill, and model lists easier to browse.
- Grouped discovery results under clear `Agents`, `Skills`, and `Models` headings and fixed the search row so clicking anywhere inside it focuses the input.

### Browser Tabs and Navigation History

- Added support for up to five browser tabs in the right panel, so you can keep several pages open and switch between them without losing your place.
- Updated browser tabs to show the current page title when available, with a hostname fallback and hover label for long names, making it easier to recognize each page at a glance.
- Increased saved browser address history from 10 to 20 entries, giving the address bar more useful recent-page suggestions.

### Context Window Warning Threshold

- Added a visual warning indicator to the composer context window meter when token usage reaches 120k — the progress ring and percentage text switch to a warning color (amber) so you can see at a glance when you are approaching the limit.
- Hovering the meter now shows a danger-style alert inside the tooltip explaining that some models may start deteriorating past 120k tokens, with a suggestion to use the handoff skill or the `/compact` command.

### Browser Annotation Safety and Fallbacks

- Hardened browser annotation handling so malformed runtime payloads no longer crash the app when comments, page metadata, element metadata, or viewport fields are missing or incomplete.
- Updated composer annotation previews and prompt-building logic to use safe fallbacks when browser annotations do not include selectors or other expected fields.

### Right Panel Shortcuts and Launcher

- Added a dedicated `mod+t` shortcut for opening the right-panel new-tab launcher, so you can jump straight into Browser, Files, Terminal, Diff, or Git without reaching for the mouse.
- Updated the right-panel launcher and tab menu ordering so Git sits alongside the other repo tools in a more predictable spot.

### Maintainability

- Enforced a hard 400-line limit for non-test TypeScript source files and a 500-line cap for test files, and split several oversized test files across the codebase to comply — keeping the codebase easier to navigate and reducing merge conflicts from large file changes.
- Removed leftover `.plans` documentation files and added placeholder test-data fixtures to keep the test infrastructure self-contained.

## v0.1.641 (4 June, 2026)

### Files Panel Live Directory Watching for Local Workspaces

- Replaced Files panel polling with scoped live directory watching so the root and currently expanded folders refresh automatically when workspace files or folders change, backed by debounced `fs.watch` events on the server and a new WebSocket subscription across the contracts layer, server RPC handlers, and web client.
- The new live watcher now supports both project roots and default chat folders like `~/Documents`, so omitting `relativePath` correctly watches the normalized workspace root instead of falling through the strict relative-path resolver.
- Updated the Files panel rendering to keep cached directory entries visible during live refreshes, eliminating flicker while watched root and expanded folders update in the background.
- Extended the same live directory-watching pattern to the file preview viewer, so open files now refresh automatically when their parent directory changes without flickering during background reloads.

### Right Panel Refactoring and Shared Host

- Consolidated the right panel into a shared host component that owns the tab strip, so all tools (Browser, Files, Terminal, Diff) open as tabs in one consistent panel instead of separate floating sheets.
- Decoupled the right panel tab coordination from the diff panel by extracting tab selection state into a generic hook and removing the diff panel's direct dependency on route-level tab state.
- Redesigned the right panel tab strip with improved visual hierarchy — the active tab uses a stronger foreground and background tint, inactive tabs are visually flattened, and the close button now sits inside the tab hover state instead of at the panel edge.
- Removed all legacy route-mounted diff panel code (`DiffPanelSheet`, `DeferredDiffPanel`), the `useMediaQuery` responsive variant that selected between them, and the `hasOpenedDiff` flag that tracked first-open state. The diff panel now renders exclusively inside the shared right-panel host tab.

### Terminal Output Batching and Scroll Stability

- Server-side PTY output is now batched before sending to the client, coalescing rapid sequential writes into a single message to reduce CPU churn and network overhead during heavy streaming.
- Client-side terminal writes are batched at the composable level so rapid output events (common during AI streaming) are applied in a single render pass instead of dozens of individual ones, eliminating intermediate flicker and scrolling jank.
- Terminal drawer resize events are deduplicated on the client to avoid redundant layout recalculations, and a retry mechanism handles edge cases on very small viewports where the resize might not take effect immediately.

### Prompt Queue Thread Affinity

- Fixed a bug where prompts queued while a thread was still running would follow the user when they navigated to a different thread — the queue state is now keyed by `threadId`, and any pending `requestAnimationFrame` callback is cancelled on thread switch or unmount. This means a queue prompt stays attached to its original thread, never auto-sends in the wrong conversation, and remains waiting in the composer when you navigate back.

### Panel and Drawer Transition Smoothing

- Left sidebar, right panel, and terminal drawer now animate with a smoother motion curve for all open and close transitions.

### Route Helper File Renaming

- Renamed `__root.bootstrap.tsx`, `__root.logic.tsx`, and `__root.recovery.ts` to `-__root.bootstrap.tsx`, `-__root.logic.tsx`, and `-__root.recovery.ts` following TanStack Router's ignore convention (files prefixed with `-` are excluded from route detection). This eliminates the startup warnings about non-route helper files not exporting a Route.

## v0.1.640 (3 June, 2026)

### Right Panel Toggle, State Persistence, and Shortcut

- Replaced the right-panel dropdown launcher with a single toggle button that opens and closes the panel via `alt+mod+b`, with the shortcut label shown in the tooltip.
- Right panel now remembers its active tab when closed — reopening restores the exact same view (Browser, Files, Terminal, or Diff) instead of resetting to the launcher.
- Added an empty-state launcher grid with four cards (Browser, Files, Terminal, Diff) that shows when the panel is empty or first opened, each card displaying its icon, description, and keyboard shortcut label.
- Added Diff as an openable tab in the `+` panel tab menu alongside Browser, Files, and Terminal.
- Fixed the `alt+mod+b` shortcut not firing on macOS, where the Option modifier changes `KeyboardEvent.key` for letter keys, by adding a code-based fallback in the keybinding matcher.

## v0.1.639 (2 June, 2026)

### Browse and Preview Files Without Leaving the App

- Added a file browser panel so you can explore your project's folders and files right inside the app — just open it from the toolbar, click through directories, and drag any file directly into your message to share it with the AI.
- When you click a file in the browser, its contents now appear in a preview pane with color-coded syntax highlighting, so you can quickly scan code without opening a separate editor.
- Double-click any file to open it — code files (TypeScript, Rust, Python, Markdown, etc.) go straight to your preferred code editor, while PDFs, images, and documents open with your system's default app.
- Dragging a file from the browser into your message now tells the AI where that file lives in your project, so it can read and work with the right file without you having to explain the path manually.

### Annotations Beyond the Browser

- Annotations are no longer limited to browser screenshots — you can now annotate code files too. Select a piece of code in the preview pane and add a note explaining what you want changed, and the AI will see both the code and your instruction when you send the message.
- This works alongside the existing browser annotations, giving you one consistent way to point the AI at exactly what you mean, whether it's a visual element on a page or a line of code.

### Visual Feedback for Ongoing Work

- Added a subtle animated indicator that shows up when long-running operations are in progress, so you always know the app is busy working on something — no more wondering if your action went through.

### Packaging and Distribution

- Updated the project homepage across the board to `bigbud.app`.
- Fixed Linux `.deb` package metadata so it installs cleanly on Debian-based distributions.
- Improved the Linux packaging pipeline to handle edge cases in Electron's build process more gracefully.

### Plan Sidebar and Chat Improvements

- The plan sidebar now shows active tasks in a more compact layout, so you can see what the AI is implementing at a glance without scrolling.
- Tuned the chat view so new content scrolling into view feels smoother and more natural as responses stream in.

### Right Panel Launcher and Tabs

- Consolidated the right-panel entry points into a single launcher so browser, files, terminal, and side chat are opened from one place instead of separate header buttons.
- Added a tab strip for the right panel so browser, files, and terminal can stay available as distinct views while you switch between them from the same workspace area.

### Right Panel Tab Polish

- Aligned the right-panel divider and tab strip with the main chat line so the header rhythm stays consistent across the layout.
- Moved the close action into the tab hover state and removed the extra close button from the panel body to keep the tab controls cleaner.

### Chat File Paths Open In App

- Clicking a supported file path in chat now opens that file in bigbud's own file viewer instead of immediately jumping out to your editor, so reading referenced code stays inside the app when possible.
- Right-clicking a supported chat file path now gives you both `Open in file viewer` and `Open externally`, while unsupported files still fall back to your usual external app or editor.
- When a chat file path includes a line reference like `:16` or `:16:23`, the in-app viewer now opens the file and scrolls to the referenced line as a best-effort target, while external open remains available when you want exact editor positioning.

### Browser Reload Actions

- Changed the desktop View menu reload shortcuts so they target the embedded browser panel instead of reloading the whole app window.
- Added a cache-bypass reload path for the browser panel, and made background browser tabs activate first before they reload so the command still works when the panel is hidden.

### Editor Detection and Windsurf Support

- Added app-aware editor detection so bigbud can discover installed code editors (VS Code, Cursor, Windsurf, Zed, etc.) on your system instead of relying on a single configured editor path.
- Added Windsurf to the editor picker with the real Windsurf app icon for easy identification.
- When you open a file via double-click or chat path, the app now routes to the best available editor automatically.

### Terminal Panel Independence

- Split terminal panel sessions from the drawer terminal so the right-panel terminal now maintains its own session independent of the bottom drawer terminal, letting you run separate commands in each without interference.

## v0.1.638 (31 May, 2026)

### Prompt Queue

- Added a prompt queue system that queues up to 5 follow-up prompts while the AI is still processing, with per-item remove, auto-flush when the turn completes, and a "Send now" button to interrupt the current turn.
- Integrated the prompt queue into a consolidated composer header (approvals, plan follow-up, prompt queue) to keep the composer UX consistent and maintainable.

### Linux Desktop Reliability

- Hardened the Linux desktop runtime to better survive GPU crashes and degraded Electron startup conditions without going silent.
- Fixed AppImage startup edge cases (including restart deadlocks) and tightened packaging verification to reduce broken releases.
- Improved Linux distribution coverage by locking builds to `ubuntu-22.04` and adding a `.deb` fallback.

### Search Palette Overhaul

- Expanded search to match against all messages within a thread (not just titles), added cross-thread message search across every thread grouped by "In this thread" vs "Messages in other threads", with debounced input (200ms) and auto-scroll to the matching message on selection.
- Extracted search matching logic into a testable module with focused unit coverage and removed the `mod+shift+f` search toggle from chat keybindings (search is now accessed exclusively through the command palette).

### Document and URL Attachment Extraction

- Added shared attachment extraction for PDF, DOCX, PPTX, and XLSX files with OCR fallbacks for images and scanned PDFs, and added a `server.readDocumentUrl` RPC backed by a remote URL reader with arXiv/IACR normalization — so uploaded documents and links are readable regardless of format.
- Added a "Read document or URL" dialog in the composer with multi-file staging and per-file removal; provider prompt assembly now appends OCR text as supplemental context while keeping original images intact.

### Pi Provider Windows Shell Safety

- Added `shell: true` on Windows for local Pi RPC process spawns to resolve CVE-2024-27980 EINVAL errors, with a `killPiChild` helper using `taskkill /T /F` to avoid orphaned process trees, and expanded tests from 1 to 7 covering shell behavior and stop semantics.
- Centralized the Windows shell logic into `Cli.ts` with reusable `shouldUseWindowsPiShell()` and `quoteWindowsPiShellCommand()` helpers, replaced duplicated inline `shell: process.platform === "win32"` checks, and added path-with-spaces quoting to prevent truncation when `.cmd` paths contain spaces.
- Extracted `describePiExit()` and `isPiRpcResponse()` into companion modules (`RpcProcess.errors.ts`, `RpcProcess.message.ts`) to keep `RpcProcess.ts` under the 400-line limit, and added regression tests for quoted space-in-path `.cmd` and shell-free `.exe` paths on Windows.
- Integrated upstream relay worker fixes from the codex relay-managed-tunnels-auth-infra branch, including secret binding preservation, HTTP trace export, and simplified observability configuration.

### Sidebar and Layout Polish

- Refined sidebar accordion layout and spacing for a more consistent, less cramped appearance.
- Tuned shared Input and Textarea focus styling to remove the overly shiny halo.
- Reduced resize-time “white bar” flashes by explicitly setting renderer root backgrounds and syncing the Electron `BrowserWindow` background color with the active light/dark theme.
- Added focused Vitest coverage for document extraction (OCR, office, URL), Pi RPC process shell and path-quoting regression tests, and sidebar/layout UI behavior.

## v0.1.637 (29 May, 2026)

### Linux Desktop Reliability

- Overhauled the desktop runtime to survive GPU crashes, missing Electron files, and rough startup conditions without going silent. The app tracks GPU process failures and automatically disables hardware acceleration on the next launch so you are not stuck in a crash loop.
- Fixed a launch deadlock where AppImage backend restarts could re-enter the outer AppImage runtime instead of the in-image executable, and added an after-extract hook that copies critical Electron binaries into the packaged app when electron-builder drops them.
- Locked Linux builds to `ubuntu-22.04` for broader AppImage compatibility, added a `.deb` package as a fallback, and wired up a verification pipeline that checks runtime files and smoke-tests the packaged backend before release.

### Desktop Crash Safety

- Added uncaught exception and rejection handlers so the main process logs what went wrong and shows a dialog instead of disappearing. Pipe errors from a dying backend child (ECONNRESET, EPIPE) are now swallowed gracefully instead of taking down the whole app.

### Provider Model Discovery

- Switched Claude and Codex from hardcoded model lists to live discovery from `claude query` and `codex app-server` at startup, so new models appear without waiting for a client update. Bumped the Codex default from `gpt-5.3-codex` to `gpt-5.5`.
- Replaced PIs inline provider name map with a shared normaliser that resolves aliases like `open-ai` → OpenAI and `google_gemini` → Google consistently across all providers.

### CI and Build Tooling

- Pinned `electron-builder` resolution to the local package before falling back to bunx for reproducible CI builds. Re-enabled the typecheck step in the release workflow.
- Skipped AppImage smoke tests in headless CI environments and fixed an `afterExtract.cjs` type check that broke on electron-builder versions that pass platform as a string.

## v0.1.636 (26 May, 2026)

### Composer Redesign

- Replaced the standalone attach paperclip button with a compact `+` menu that bundles file uploads, agent calls, and skill usage into one clean entry point, so you can add files, summon an agent, or browse skills from the same spot without hunting for separate buttons.
- The `+` menu lets you add an agent or skill anywhere in the middle of what you are typing, not just at the very start of a message like the old `/` commands required.
- Simplified the composer footer to always stay compact — Build, Access, and Plan mode controls are now tucked behind a `...` overflow menu instead of taking up space when they are not needed.
- Increased the slash-command menu height so large skill lists are easier to browse without scrolling.

### Skill and Agent Discovery

- Fixed the composer skill menu so `/skill` and `/skills` now show the same results instead of different counts, and added live skill and agent totals (e.g. "Browse discovered skills (78 total)") to slash-command descriptions so you know what is available before opening the menu.
- Fixed skill discovery for Cursor's dedicated `.cursor/skills-cursor/` folder and OpenCode's JSON-format agent config files, so those skills and agents appear reliably in the picker.
- Added diagnostic logging to catch silent discovery failures, making it easier to troubleshoot when expected skills do not show up.

### Streaming and Scrolling

- Fixed a bug where a focused message could keep flashing and scrolling into view during active AI streaming, making it hard to keep reading new content while a specific message was highlighted.

### Git Branch Toolbar

- Replaced the standalone "New project" button in the branch toolbar with a full project dropdown menu that shows the current project name, recent threads for quick navigation, a full project switcher, and an "Add new project" option — so you can switch projects or jump to a recent thread without leaving the toolbar.
- Tightened the branch selector chevron icon sizing for a more consistent toolbar look.

## v0.1.635 (22 May, 2026)

### Thread Branching

- Added the ability to fork a thread from any user or assistant message, so you can branch a conversation at a specific point instead of only copying the full history.
- Renamed all thread forking terminology to branching across the UI for consistent language, including sidebar actions, context menus, toasts, and tooltips.
- Extracted a shared `MessageBranchButton` component and added focused test coverage for branch button display and edge cases.

### Terminal Stability

- Fixed a terminal flickering bug that caused the xterm instance to remount on every composer keystroke, and added autofocus guards so the terminal no longer steals focus while you are typing in the composer.

### Marketing and Social

- Refreshed the Open Graph image and Twitter card preview with a dedicated social preview graphic, and updated the download page screenshot to a light-theme workspace view.

### Remote SSH

- Improved remote SSH authentication handling by shortening password-auth control socket paths to fit within macOS socket limits, added a regression test for long SSH execution target IDs, and clarified in the remote project dialog that leaving the key path blank uses agent or default identities.

## v0.1.634 (19 May, 2026)

### Desktop Signing and Distribution

- Added full macOS code signing and notarization to the CI release workflow via certificate-based import and an explicit `@electron/notarize` hook, disabled the app-sandbox entitlement, and fixed entitlements path resolution so packaged `.dmg` builds are properly signed, notarized, and launch without sandbox restrictions.
- Added beta download links with a dynamic release-source selector on the marketing site and made the home page download button platform-aware so visitors receive the correct artifact for their OS.

### Browser Panel

- Fixed a double-click link navigation bug in the browser panel so rapid clicks reliably navigate to the intended URL instead of dropping the second navigation request.

### File Access Permission System

- Added a first-launch file access permission dialog and a dedicated Settings section that let macOS users choose between unrestricted access or scoped common-folder access, with per-folder status indicators, reset controls, and a direct link to macOS System Settings.
- Added persistable client settings (`fileAccessPermissionLevel`, `hasSeenFileAccessPrompt`) and a DesktopBridge IPC channel for requesting and reporting folder-level access from the Electron main process.

### Developer Tooling

- Removed the deprecated `--parallel` flag from the dev-runner's `MODE_ARGS` for `dev` and `dev:desktop` modes, since `persistent: true` in `turbo.json` already handles concurrent task execution and `--parallel` has been deprecated upstream.

## v0.1.628 (18 May, 2026)

### Remote Projects and Reconnects

- Added first-class remote project support, so you can connect bigbud to a project over SSH and work with it without having to keep the whole AI runtime on the remote machine.
- Added remote-project support across Pi, Codex, OpenCode, Claude, and Copilot, with clearer handling when a provider or runtime combination is not supported.
- Added a more complete remote project setup flow, including provider runtime selection when creating a remote project.
- Added safer reconnect behavior for remote projects so, after restart, saved remote workspaces stay disconnected until SSH access is verified again instead of appearing ready and failing later.
- Added verification checks across the main remote actions, including opening projects, activating threads, starting turns, opening terminals, and creating draft threads, so remote work resumes only after access is confirmed.
- Added password-based SSH reconnect alongside SSH key unlock, using the same temporary in-app unlock flow without saving secrets.

### Realtime Speech to Text

- Switched voice transcription to the current OpenAI Realtime transcription session flow instead of the older transcription path.
- Simplified speech-to-text model selection to the supported realtime model, `gpt-realtime-whisper`, and reset older saved STT values so they do not leak into the new flow.
- Improved failure feedback so microphone or transcription problems now surface as clearer composer toasts without repeating the same alert over and over.

### Provider Reliability and App Startup

- Fixed a GitHub Copilot prompt bug where clarification requests could get stuck waiting for input instead of resuming the active turn.
- Completed the remaining Copilot remote-workspace wiring so Copilot can follow the same local-runtime remote-project model as the other supported providers.
- Replaced the old startup shell loading treatment with a dedicated splash screen and short fade-out transition so launch feels cleaner and less visually noisy.
- Fixed a provider settings model row key collision that caused duplicate React key warnings when a provider like Pi or OpenCode exposed the same model slug from multiple sub-providers.
- Stabilized Pi RPC lifecycle and chat streaming to reduce session drops and improve turn reliability.

### Branding

- Updated the product identity from Alpha to Beta across the entire application surface, matching the current maturity of the runtime.

### UI Polish

- Changed the command palette shortcut from `mod+k` to `mod+p` and centered its dialog layout for better discoverability and focus.
- Reduced sidebar icon sizes and switched to diagonal pin icons for a cleaner, more compact sidebar appearance.

### Skill and Agent Discovery

- Expanded discovered-skill support so the app now respects friendly skill titles from `SKILL.md` while preserving canonical skill names for invocation, which makes Pi, OpenCode, and other shared skill directories render much more cleanly in the UI.
- Added Cursor skill discovery using the documented `.cursor/skills` roots alongside the existing shared and provider-specific skill locations, and kept recursive `SKILL.md` scanning so nested skill directories continue to work.
- Improved `/skills` browsing so partial command input like `/sk` now enters the skill discovery flow earlier instead of staying in the generic slash-command list.
- Refined the `/skills` and `@agent` suggestion menus to show name, provider, and a short inline description more clearly, with a top-positioned tooltip for the full details on hover.

- Added focused server, unit, and browser coverage for remote project routing, SSH reconnect and verification flows, Copilot prompt recovery, and the new realtime voice transcription handshake and error handling paths.
- Revalidated recent work in this window with `bun fmt`, `bun lint`, targeted Vitest and browser runs, and `bun typecheck`.

### Maintainability

- Refactored multiple oversized TypeScript modules across the server to stay at or under 400 lines per file, including the WebSocket RPC router, GitManager pull-request and stacked-action flows, GitStatus detail readers, thread-turn start decider, UI store, OpenCode event mapping and version checks, shell WebSocket dispatch, and dev-runner orchestration projector.

## v0.1.625 (14 May, 2026)

### Conversation Flow and Context

- Added inline replies for both your messages and AI messages, with a compact quoted preview in the composer and in chat so follow-up questions can point to a specific earlier message.
- Carried reply context all the way through the app, including reconnects and restarts, so the AI can still understand what you replied to instead of losing that reference mid-conversation.
- Fixed live-update gaps that could make new messages or deleted threads appear only after a reload.
- Corrected timeline ordering so visible thinking or work steps appear before the final answer when they land at nearly the same time.
- Improved first-message thread titles by seeding better fallback titles and retrying weak AI-generated titles instead of leaving chats with vague placeholders.

### Thinking and Response Visibility

- Improved streamed thinking visibility across supported AI services so reasoning updates appear more consistently instead of leaking into the wrong part of the conversation.
- Made the `Stream thinking` setting apply end to end, so hidden thinking stays hidden and visible thinking gets its own cleaner layout when enabled.

### Sidebar and Organization

- Added a new pinned section in the sidebar so you can keep up to five important chats easy to reach without changing where those chats belong.
- Split sidebar search into its own section, kept pinned chats out of numbered quick-jump ordering, and preserved the pinned section's open or closed state across reloads.

### Approvals and Session Reliability

- Reworked approval prompts so they stay tied to the chat they came from instead of pulling you into another thread automatically.
- Added clearer approval context, including the source chat, project, and folder, plus an explicit action to open that thread when you want to inspect it.
- Tightened approval availability so session-level approval controls are shown only when the connected AI service actually supports them.
- Hardened OpenCode session handling so prompts recover more gracefully from broken transport state and stream results more reliably.

- Added focused unit, integration, and browser coverage for replies, thinking visibility, title generation, sidebar pinning, approvals, and OpenCode session recovery.
- Revalidated this work with `bun fmt`, `bun lint`, `bun run test`, and `bun typecheck`.

## v0.1.624 (13 May, 2026)

### Runtime and Thread UX Reliability

- Preserved thread session state more aggressively when a provider turn starts, keeping sessions marked `running` with the active turn id even when provider session updates lag behind the send operation.
- Avoided creating empty assistant messages when providers complete without yielding any assistant text.
- Switched assistant streaming to the default delivery setting, added immediate UI flushing for streaming assistant message events, and extracted orchestration-event coalescing helpers into a shared route helper module.
- Added deterministic fork-title suffixing like `(A)`, `(B)`, and `(AA)` for branched threads, updated the sidebar fork icon, and added focused coverage for fork title generation.
- Added a close action to the diff panel and tightened a few scroll/terminal action state updates to reduce redundant UI churn.

### Chat Shell Commands

- Added bang-prefixed shell mode in the chat composer so quick commands like `!ls` can run directly from the chatbox without opening the in-app terminal.
- Introduced a dedicated `thread.shell.run` orchestration command and server-side shell dispatch path that resolves cwd from the thread worktree, project folder, or `defaultChatCwd` fallback for chat-only threads.
- Moved chatbox shell execution onto the hidden PTY path so interactive shell startup state, aliases, and per-thread working-directory changes behave much closer to the in-app terminal.
- Added streamed shell output with automatic promotion from normal chat results into a bounded live-tail view for long-running commands like `docker compose up`, preventing unbounded message growth while still surfacing current logs in chat.

### Provider and Model Routing

- Added native Cursor-backed git text generation routing instead of falling Cursor requests back to Codex.
- Normalized Cursor model options against capability metadata and exposed Cursor-specific model options throughout the app's provider selection helpers, which also covers desktop builds because the desktop shell embeds the shared web UI.

### Settings Navigation

- Split Settings into dedicated routed sections for `Notifications`, `Providers`, `AI`, `Keybindings`, `Archive`, and `About` instead of keeping most controls under a single general page.
- Moved AI-specific controls, including assistant streaming and text-generation model settings, into a new AI section alongside speech-to-text configuration.

### Provider Structure

- Reorganized server-side provider layers and services into per-provider directories so the filesystem layout now matches runtime ownership for Claude, Codex, Copilot, Cursor, OpenCode, and Pi.
- Folded Pi provider cleanup into the same refactor by splitting session-control logic into its own module and adding focused Pi adapter tests for methods and stream handling.

## v0.1.623 (11 May, 2026)

### Sidebar Threads

- Fixed the project sidebar's `See more (N)` thread count so it now reflects the full hidden thread set instead of a stale locally previewed subset.
- Removed duplicate per-project preview/counting logic and aligned project thread expansion with the shared sidebar rendering state, which keeps the count correct after deleting hidden project threads.
- Confirmed recent chats were already counting hidden threads from the full rendered recents list, so no matching recents fix was needed.

### Deletion Reliability

- Routed `project.delete` through the same staged server-side deletion workflow as thread deletion, so live child threads are stopped and deleted before the project is finalized.
- Moved thread and project cleanup guarantees behind the server lifecycle, including provider shutdown, terminal teardown, and browser cleanup before final deletion events are emitted.
- Delayed orphaned worktree removal until the client observes the final `thread.deleted` result instead of deleting files optimistically after the initial request.
- Corrected thread deletion lifecycle timestamps so `thread.delete.finalize` and `thread.delete.abort` now record the actual cleanup completion time rather than the original request time.

## v0.1.622 (11 May, 2026)

### Marketing

- Removed the marketing download page's client-side release cache so it always fetches the latest published GitHub release metadata on load.
- Fixed a stale-version issue where the download UI could keep showing and linking an older release like `v0.1.620` after a newer release such as `v0.1.621` had already been published.

## v0.1.621 (11 May, 2026)

### Reliability

- Fixed a broken OpenCode turn path where the app could emit `turn.started` and then appear to hang because the current OpenCode `promptAsync` flow returned without producing follow-up session events.
- Switched OpenCode turn execution to a background `prompt` flow and mapped the final response back into canonical runtime events so completions, token usage, and upstream provider failures are surfaced predictably again.
- Made the PDF extraction test self-contained by generating a valid PDF fixture instead of depending on a user-specific local file path.

- Recent work in this window included validation with `bun fmt`, `bun lint`, `bun run test`, and `bun typecheck`, plus focused provider verification for the OpenCode fix.

## v0.1.620 (11 May, 2026)

### UI and Marketing

- Refined the marketing site structure and presentation, including the new changelog page, updated homepage/download layouts, and shared layout cleanup.
- Added a few app-facing polish changes, including route-aware page titles and minor branding cleanup.

## v0.1.619 (5 May, 2026)

### Thread Forking

- Added thread forking capability so users can branch conversations from any point in a thread's history.
- Implemented seed message preparation that filters streaming messages, caps at 200 messages, and maps to the server's thread creation format.
- Added fork action to thread row menu with UI integration in the sidebar.

### Session Reasons

- Added `reason` column to `projection_thread_sessions` table for storing session descriptions or context.
- Updated projection pipeline, snapshot queries, and persistence layers to support session reasons.

### Document Text Extraction

- Added text extraction from PDF and DOCX files as first-class attachments.
- PDF extraction uses the system's `pdftotext` binary (Poppler) for robust CID-keyed font handling.
- DOCX extraction uses the `docx` library for parsing Word documents.
- Normalizes extracted text (whitespace, line breaks) and truncates to 32,000 characters.

### Browser Panel Coordination

- Added browser/diff panel coordinator to ensure only one right panel is open at a time.
- Closes diff panel when opening browser panel and vice versa.
- Integrated panel state coordination with the browser panel store.

### Provider Updates

- Refined OpenCode provider session handling and event mapping for better answer flow compatibility.
- Improved Pi adapter session helpers and method handling.

- Added focused tests for OpenCode event mapping, document text extraction, browser panel coordination, thread fork seed preparation, and provider command reactor handlers.

## v0.1.618 (2 May, 2026)

### Embedded Browser Link Handling and Annotation Controls

- Routed chat-rendered links and shared in-app `openExternal` actions through the embedded browser panel instead of sending them straight to the system browser.
- Added an explicit address-bar action for opening the current embedded page in the user's default external browser.
- Synced the browser panel's local address/navigation state with store-driven URL changes so clicking links reliably navigates the embedded browser to the requested page.
- Forced embedded-browser popup and new-tab attempts into the current tab where possible, while tightening the iframe fallback so it does not spawn separate popup windows.
- Replaced browser toolbar native tooltips with the app's shared tooltip component so browser controls match the rest of the UI.
- Improved browser annotation mode so it behaves like a real toggle, supports cancel via repeated click and `Escape`, and keeps its active-state styling in sync with the current annotation session.
- Fixed browser annotation capture so screenshots exclude the floating annotation panel while preserving the selected-element highlight, keeping the image aligned with the captured element metadata.

### Browser Annotations in Composer and Chat

- Refactored browser annotations into first-class composer draft attachments instead of dumping their full metadata directly into the prompt editor as soon as they are created.
- Preserved normal screenshot image attachments for annotations while storing the selected element metadata separately so the composer stays compact and easier to edit.
- Appended the full annotation metadata back into the outgoing user message only at send time so providers still receive the complete page, viewport, and selected-element context.
- Added annotation draft persistence and normalization so browser annotations survive reloads alongside the rest of the composer draft state.
- Added a grouped annotation attachment pill in the composer, with structured annotation cards in its details view and an inline remove action that clears the linked annotation screenshots as well.
- Updated sent user messages so annotation metadata is rendered as a compact attachment-style disclosure in chat instead of a raw block of visible prompt text.
- Matched annotation pills in both composer and chat to the existing neutral document/file attachment styling while keeping the annotation icon blue for recognition.

- Added focused unit and browser-mode tests for embedded-browser link routing, browser toolbar actions, and annotation mode lifecycle and capture helper behavior.
- Added focused tests for composer annotation attachment styling and removal, sent-message annotation rendering, annotation prompt formatting, persisted composer annotation state, and browser-annotation parsing behavior.
- Revalidated the repo with `bun fmt`, `bun lint`, `bun run test`, and `bun typecheck`.

## v0.1.615 to v0.1.617 (27 April, 2026 to 1 May, 2026)

### Browser Workspace and Navigation

- Added an embedded browser panel inside the chat workspace, with back, forward, reload, close, and address controls, plus a keyboard shortcut for quickly opening and closing the panel.
- Added browser-side page actions so provider-driven browser work can plug into the app more naturally.
- Added browser annotations so selected page elements and screenshots can be sent into the composer as working context.
- Added browser history with global deduplication, page title tracking, favicon tracking, and suggestion dropdown behavior so revisiting recent pages is faster and less noisy.

### Speech to Text

- Added Speech-to-Text voice dictation powered by OpenAI's Realtime Transcription API.
- Implemented microphone capture with an `AudioWorkletNode`, streaming audio directly from the client to OpenAI instead of routing it through the bigbud server.
- Added settings for API key and transcription model selection, plus composer UI states for recording, listening, and voice-only input.
- Added desktop permission handling and entitlement changes needed for microphone access on Electron builds.

### Provider and Runtime Reliability

- Adapted upstream reliability fixes into bigbud's current architecture instead of copying upstream modules directly.
- Hardened Claude and OpenCode structured question/answer flows so newer SDK answer-key behavior continues to map correctly into bigbud UI state.
- Improved Codex runtime compatibility with newer event names, child-conversation routing, turn policy handling, and transcript event mapping.
- Refined provider session lifecycle handling so stale sessions are cleaned up more predictably when switching providers.
- Reworked provider registration into a more data-driven shape to make the registry easier to maintain while preserving bigbud's provider model.
- Normalized persisted composer model selections so upstream-style option arrays and Cursor option data are preserved correctly across reloads and migrations.
- Guarded WebSocket lifecycle updates against stale transport callbacks after reconnects, reducing incorrect disconnected/error regressions.

### Sidebar, Search, and Thread Navigation

- Moved the `Search` action into the sidebar above `Chats`, matched its section typography and spacing, and aligned the visible icon sizing with the surrounding sidebar controls.
- Removed the misplaced search action from the chat header.
- Fixed recent-thread jump behavior so only the first visible recent chats consume numbered jump slots before project threads.
- Corrected `See more` handling so hidden recent chats no longer steal thread-jump positions.
- Improved mobile sidebar behavior by closing or keeping focus in the right places after thread, project, and archive actions.

### Model Picker and Composer UX

- Added recently used models per provider so each model picker can surface the most relevant recent choices first.
- Added search by sub-provider group name in the model picker so typing vendor labels like `Anthropic` or `Gemini` finds matching models quickly.
- Reduced duplicate entries and tightened recent-model normalization so provider pickers behave more consistently.
- Polished compact toolbar controls and related chat header actions.

### Desktop Update and Unsigned Build Workflow

- Improved runtime code-signature detection for macOS and Windows builds.
- Fixed auto-update behavior for unsigned builds and added timeout recovery for silent install failures.
- Added clearer UI feedback when a downloaded desktop update must be installed manually.
- Added manual install guidance in Settings for unsigned builds, including platform-specific commands and copy support.
- Disabled macOS code signing fully for unsigned builds so packaging no longer fails during `preAutoEntitlements` fallback behavior.

### Desktop Clipboard and Permissions

- Fixed copy-to-clipboard in the desktop app by routing clipboard writes through DesktopBridge IPC instead of relying on renderer clipboard permissions.
- Preserved normal browser clipboard behavior for the web app while avoiding Electron sandbox permission fallout.

### Visual and Theme Refinements

- Swapped brand-heavy blue accents for more neutral primary theme tokens while keeping informational blue for status-oriented UI.
- Updated activity indicators so agent-working states still read clearly after the theme token shift.

### Git, PR, and Terminal Improvements

- Hid merged or closed PRs from branch status when viewing the default branch to reduce stale PR context.
- Prevented non-approval user-input activities from creating pending approval projection rows.
- Relaxed terminal dimension validation so compact terminal layouts are accepted while still enforcing sane limits.

### Provider SDK and Dependency Updates

- Updated major provider SDK dependencies, including Claude, Copilot, OpenCode, and Pi, to stay aligned with current provider behavior.
- Adjusted Copilot approval mapping for newer SDK request and decision shapes.
- Updated bundled Pi support again, moving `@mariozechner/pi-coding-agent` from `0.70.2` to `0.71.1` after confirming the current Pi RPC integration path remained compatible.

### Documentation and Planning

- Added the browser integration planning document under `docs/browser-integration-plan.md` to capture the intended Chromium/browser workflow direction.
- Added this `docs/CHANGELOG.md` so the recent cross-branch development work has a documented narrative instead of being discoverable only through commit history.

- Recent work in this window included repeated validation with `bun fmt`, `bun lint`, `bun typecheck`, and targeted Vitest coverage where behavior or provider/runtime handling changed.
