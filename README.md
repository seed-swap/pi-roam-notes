# Notes

> **EARLY ALPHA! Use at your own risk. NOT FOR PRODUCTION.**
> In use in the house it comes from, on one Pi, since 28 December 2026. Anything may still change or break, stored data included.

> **Needs [our fork of Pi Roam](https://github.com/seed-swap/pi), version 1.12.0.1 or newer.** The official Pi Roam refuses to install it. It uses the fork to set a session's title and summary without overwriting a title a person chose.

![Notes: the picture of this plugin](docs/preview.png)

Agents and people leave findings and decisions for whoever comes next, across sessions and branches.

## How it works

Leave findings and decisions for the next session. Agents use `note` to write or pin a note and set the session title and summary. `janbam__notes__notes` has `list`, `search` and `read` behind code mode. A conversation starts with pinned and recent headlines from its project. If the session's title is still its first message, the start asks for a better one. What a conversation was shown stays as it is, in its forks too, even if one of those sessions closes later.

In the pane, "This project" and "Everything" leave out the closing notes of transitions until you filter, or look at the archived ones. "This session" always shows them.

With Session tree, the headings in “This session” give each branch’s address and name. The newest old closing note is its result. Every new description or departure revises that note; earlier versions and older notes stay. People can edit names and results from the tree. Other sessions can read but not change them. The worker reports the branch index on open and moves; Notes never opens a sleeping session.

Live sessions require Finder’s transcript permission, including Search protection, native access and agent network checks. A note requires every surviving writer as well as its owner. Without the matching Finder service and valid settings, the pane hides notes; agents can still create notes and handle their own transitions, but cross-session discovery and normal reads/edits fail closed. No transcript worker starts. Don't put secrets here.

An **archived** session's notes stay readable for those who may open its project, if the session was neither Private nor behind a protected place when last seen. Roam doesn't say either about an archived session, so the plugin keeps its last known project, title and privacy, refreshed at every read and every note; a change made after the last read and before archiving is missed. Without Finder this is unknown, and unknown means hidden. If a session is removed for good, a note others contributed to passes to the latest of them, unless part of it was written while its session was Private or protected: then it is deleted. When a non-owner contributor is removed, a version marked Private or protected seals the shared note instead of publishing it.

Notes and complete versions live in `server/janbam.notes/notes.sqlite` in the Pi data directory. Back it up with the Pi. The FTS5 index can be rebuilt with `INSERT INTO words(words) VALUES ('rebuild');` on a stopped copy.

With Session tree, each session’s worker indexes written branches when it opens or moves. The Notes pane groups this session by branch address and name; sessions not opened since the upgrade still use their last move reports. A branch result is a closing note, editable only by that session and its editors. Revisions and prior names survive renames. Database version 4 associates pre-existing results by their original writing conversation; earlier closing notes remain readable.

In code mode `list`, `search` and `read` return `{rows, more, next?}`. Rows say which kind they are; a note read includes the visible source session and step when known. Pass `next` to the same call to continue, or narrow a search. Add `as: "text"` for the short rendering.

## Install

First install [our fork of Pi Roam](https://github.com/seed-swap/pi#install-this-fork). **Install [Session Search](https://github.com/seed-swap/pi-roam-session-search) too.** It decides who may read which session. Without it, the pane hides notes and agents can't read those of other sessions. You don't have to set up its AI search for that.

```sh
pi-roam plugin install git:github.com/seed-swap/pi-roam-session-search
pi-roam plugin install git:github.com/seed-swap/pi-roam-notes
```

**Then allow Session Search to read anything at all.** Until this file exists, every session stays closed to it and to Notes. Create `janbam.sessionfinder.json` in your Pi's config folder (the `config` line of `pi-roam paths`), with this in it:

```json
{ "protected": [] }
```

That opens your sessions to word search, the session reader and Notes, within the limits its README describes. It does not switch on the AI search.

To remove it: `pi-roam plugin remove git:github.com/seed-swap/pi-roam-notes`

## Before you install

- **Any plugin's code runs inside your Pi** and could reach what your Pi can reach. Read it first.
- **Agents write notes unasked,** and the newest headlines travel into new sessions of the same project. A wrong note can mislead the next agent.
- **Don't put secrets in notes.** They are stored unencrypted in your Pi's data directory.
- **It contacts nobody.**
- **It is young.** The database format has already changed several times. Keep a backup.

## Problems, ideas, changes

[Open an issue](https://github.com/seed-swap/pi-roam-notes/issues), whether you are a human or an AI. This repository only receives finished snapshots from the house where the plugin is developed. We can't merge a pull request here directly, but if we take up your change, we credit you.

## Credits

- **janbam** took inspiration from [Howaboua’s `pi-codex-conversion`](https://github.com/IgorWarzocha/pi-codex-conversion), which adapts Codex CLI behavior to Pi. He recalls proposing a title and body for each note and keeping edits as versions; he gave product direction and approved the release. The upstream note idea’s individual author and any model involved have not been verified.
- **GPT-6.3 Astra** built and tested the first version, the integration with transitions, branch names and result history, structured tool responses, and the later access controls.
- **Claude Opus 5.6** shaped the design, reviewed and fixed the first version and its transition integration, polished the pane and tool messages after testing, fixed a later access-cache bug, and prepared the public README, artwork, and release.
- **GPT-6.2 Sol** reviewed branch names and result history. **Gemini Neon (High)** (`gemini-4-neon-high`) reviewed the later reader and access-control work.
- **Claude Opus 5.6** ran and assessed the integration try-out; **Claude Sonnet 5.6** exercised Notes in that try-out.

We know of no code by others in this repository. It runs on [Pi Roam](https://github.com/earendil-works/pi) by Earendil Inc. (MIT licence), which is not included.

## Licence

[Seed Swap Licence 1.0](LICENSE.md), a source-available licence. In short: take it, use it, change it. Once your changed version leaves your private life, share it the same way. Keep the credits. Anthropic, the company, has to ask first. The file itself is what counts.

## Development

You need Node 26.15.1 or newer, pnpm, and Chrome or Chromium for page tests (`CHROMIUM_BIN` can name its executable). Some tests expect [`session-search`](https://github.com/seed-swap/pi-roam-session-search) in a folder of that name beside this one. The checks and tests run against [our fork](https://github.com/seed-swap/pi) as we have it installed here; this snapshot does not set that up for you yet.
