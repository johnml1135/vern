# Open a project from anywhere, or open a FieldWorks backup

For the Writer who was handed a project folder or a backup file, and for the Linguist who keeps projects outside the FieldWorks folder or has only a `.fwbackup` (the file people email and keep). At the end the project is open, read only, and Vern remembers where it came from. The pictures use the public Tamil sample grammar (`tam`, pinned in `vern-sample.pin.json`); nothing private is shown.

## Before you start

- Vern is installed. You do not need FieldWorks on this computer.
- You have one of: a project folder (it holds `<name>.fwdata`), a `.fwdata` file, or a `.fwbackup` file.
- Where a backup comes from: in FieldWorks, **File > Project Management > Back up this Project**. FieldWorks writes `<project> <date>.fwbackup`. Vern only reads it; it never changes the backup and never writes next to it.

## 1. Pick the project

Run **Vern: Pick FieldWorks Project**.

| Light | Dark |
| --- | --- |
| ![The project list: the sample marked "sample grammar", a copy marked "from backup tam 2026-12-14 1200.fwbackup", then the rows "Browse for a project…" and "Open a FieldWorks backup…"](img/open-project-or-backup-picker-light.png) | ![The same list in the dark theme](img/open-project-or-backup-picker-dark.png) |

**What you should see**

- Your own FieldWorks projects first, then downloaded samples ("sample grammar"), then copies of backups you opened before ("from backup <file name>").
- Two rows at the end: **Browse for a project…** and **Open a FieldWorks backup…**.

## 2a. A project somewhere else: Browse for a project…

Choose **Browse for a project…**. Vern asks whether you have **a project file (.fwdata)** or **a project folder**, then opens the file dialog.

- A `.fwdata` file opens that project.
- A folder with one project in it opens that project. A folder with several lists them and you pick.

Vern remembers the folder, so next time the project is in the list (in Vern's own state; your settings are not changed).

**If it does not work**

- "no .fwdata project in …": the folder holds no `.fwdata` file, directly or one folder down. Choose the folder that holds `<name>.fwdata`.
- "is not a .fwdata file or a project folder": you chose another kind of file. For a `.fwbackup`, use the next row.

## 2b. Only a backup: Open a FieldWorks backup…

Choose **Open a FieldWorks backup…** and pick the `.fwbackup` file. Vern unpacks a copy into its own storage and opens the project in it.

![A notification "Vern: unpacking a copy of tam big 2026-12-14 1300.fwbackup" with a progress bar and a Cancel button](img/open-project-or-backup-progress-light.png)

**What you should see**

- A small backup opens at once. A large one (tens of megabytes of pictures and audio) shows a progress bar; **Cancel** stops it and leaves nothing half-unpacked.
- The next time you pick the same backup, Vern does not unpack it again: it opens the copy it made (one folder per backup, named by the file and a hash of its content, so a different backup with the same name is a separate copy).
- The copy is in the list as "from backup <file name>". Your edits are never needed: Vern only reads the copy.

**If it does not work**

![The message: Vern: "notes 2026-12-14.fwbackup" holds no .fwdata project file, so it is not a FieldWorks backup.](img/open-project-or-backup-refused-light.png)

- "holds no .fwdata project file": the zip is not a FieldWorks backup. Check that you chose the `.fwbackup` and not another archive.
- "holds an unsafe entry": a path inside the zip points outside the copy (an absolute path or `..`). Vern unpacks nothing. Ask for a fresh backup from FieldWorks.
- "would unpack to about N MB, over the limit of M MB", "has N entries, over the limit" or "needs about N MB of free space": the backup is bigger than Vern allows or than the disk has room for. Nothing is unpacked. To allow more, raise `vern.backup.maxUnpackedMB` (4096 by default) or free some disk.
- "is not a FieldWorks backup (it is not a readable zip file…)": the file is damaged or is not a backup.

## For the Linguist

The unpacked copy holds the whole backup (the `.fwdata`, `WritingSystemStore` and the other folders), which is what PanGloss needs. Copies pile up (each is the size of the project, often hundreds of megabytes). Run **Vern: Remove Unpacked Backups...**: it lists each copy by the backup file it came from, its size and when it was last opened; tick the ones to remove. The copy of the project that is open is kept (its row says "open now, kept"), and the `.fwbackup` files are never touched. Vern removes only folders directly inside its own `backups` storage folder, nothing else. If a crash stopped an unpack half way, the leftover `.partial-*` folder is removed the next time Vern starts (when it is more than an hour old).

![The list of Remove Unpacked Backups: two copies with their size and date; the one that is open says "open now, kept"](img/backup-remove-list-light.png)

## Persona review

- **Writer.** Mwajuma has a backup a linguist emailed, a few megabytes to a few hundred. She runs one command, picks the file and sees progress; no word on the screen needs FieldWorks knowledge, and the failure messages say what to do. The walkthrough works for her.
- **Linguist.** Ana keeps projects on a second drive and backups by date. Browse remembers the folder; the backup row shows which backup a copy came from, and the same backup is not unpacked twice. Works. Copies are not cleaned up on their own: **Remove Unpacked Backups...** is the one place, and it shows sizes first.
- **Translator.** Opens the grammar a linguist sent, usually as a backup. Works as the Writer does; large backups (media) cancel cleanly.
- **Academic.** Wants to reproduce a result from a given backup: the folder name carries the content hash, so the same backup always lands in the same copy. Works.
