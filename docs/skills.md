# Skills

A skill teaches the assistant how to do one kind of task. It is a folder with a `SKILL.md`, in the
[common format](https://agentskills.io) that other agents use too, so skills made for those can be used here. What they say about tools of another agent may not apply.

```
skills/
  weekly-report/
    SKILL.md
    references/template.md
    scripts/count.py
```

```markdown
---
name: weekly-report
description: Writes the weekly report from the calendar and the finished requests. Use when asked to sum up a week.
---

1. Read this week's events from the work calendar.
2. …
```

Put folders, or links to folders, into `skills/` at the root of the repository, or into the folder that
`LINHCHI_SKILLS` names. Git ignores that folder. A new skill counts from the next message on. The page **Scripts** lists
them, and says what is wrong with a folder that cannot be used.

- `name` is the name of the folder: lower-case letters, digits and single hyphens.
- `description` is all the assistant sees until a task fits, so say what the skill does and when to use it.
- Other files are read when the instructions point to them. Scripts run in the isolated box (`npm run box`), where the
  files of the skill are in `/work/skills/<name>`.

**A skill gives no rights.** What needs approval still needs it, scripts have no network without it, and `allowed-tools`
is ignored. But its text counts as yours, so read a skill before you add it. Skills are used in chats and schedules,
never for messages that come from services.
