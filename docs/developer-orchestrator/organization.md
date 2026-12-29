# Who does what in a project

A project has three roles, whatever its size (`20261230100000_director_workers_and_independent_qa.sql`):

- **Project Director**: plans, sets the scope and the order of the work, appoints the workers, gives each one its contract,
  judges what comes back and decides what is repaired. It never writes code.
- **Workers**: development, research and specialized work. A project may have any number of them, with different areas,
  dependencies and scopes, several milestones, and work that runs at the same time.
- **Independent QA**: a worker without the right to write code. It reviews what others built and is never its author.

There is no level in between. The Director's appointment of anyone but a worker is refused, in the application
(`assertManagementCommands`) and in the database (`project_org_decide_hierarchy`). Organizations of earlier projects that had
Functional Directors, Managers or Supervisors keep their nodes, decisions and evidence; nothing appoints a new one.

## The work of a milestone

The Director orders one package for each approved milestone. Its contract holds the objective, the deliverables, the acceptance
criteria, the packages it depends on, the paths it may write, tokens, deadline, attempts and three people: the coder, the writer
of the report and the reviewer. The reviewer is neither of the others. Every worker has a contract of its own
(`project_worker_contracts`): one objective, measurable criteria, exact files, an estimate with its uncertainty, a deadline and
the number of assignments. The same contract given twice is one contract; a changed one is refused.

A finished package returns to the Director, who judges the original criteria on the exact reviewed commit. A rejection keeps the
evidence and the usage; a repair keeps the contract and starts at the saved code. Attempts are limited by the contract. A worker
is certified on its accepted work, and the project closes only after the assessment of the whole.

Two scopes are checked: the whole difference from the start against the project's paths, and the difference from the last
accepted package against the package's files.

## What needs no judgment

The application decides these itself, in the scheduler's transaction and with the same checks (`general-delivery.md`, "The
workers that carry the phases, and what the application decides itself").

`tests/whole-project-postgres.test.mjs` runs whole projects of this kind on every migration as production has it.
