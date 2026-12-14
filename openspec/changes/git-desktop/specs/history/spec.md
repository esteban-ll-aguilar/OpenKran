## ADDED Requirements

### Requirement: Git workspace
OpenKran SHALL show history and support local changes and remote sync.

#### Scenario: Merge
- **WHEN** a user opens a repository with a merge
- **THEN** the graph connects both parents

#### Scenario: Commit
- **WHEN** a user stages a file and commits
- **THEN** history shows the new commit

#### Scenario: Index review
- **WHEN** the user switches between Path and Tree
- **THEN** both views show the same staged and unstaged files

#### Scenario: Clean history
- **WHEN** a repository with commits has no changes
- **THEN** history hides WIP and opens HEAD by default

#### Scenario: Review
- **WHEN** a user selects a file
- **THEN** a central viewer replaces the graph while preserving the inspector

#### Scenario: Actions
- **WHEN** the user right-clicks a commit
- **THEN** the menu acts on the clicked revision

#### Scenario: Hosted review
- **WHEN** a user loads requests and issues for a supported remote
- **THEN** the sidebar separates issues from requests and links known head revisions to history

#### Scenario: Network isolation
- **WHEN** the user opens a local repository
- **THEN** the desktop client SHALL wait for an explicit remote action before sending any API request

#### Scenario: Plan local history
- **WHEN** a user opens interactive rebase on a base commit
- **THEN** the user can reorder, pick, reword, squash and drop eligible commits before execution

#### Scenario: Stale rebase
- **WHEN** the checkout changes after the user creates a plan
- **THEN** OpenKran SHALL reject the plan before applying any changes
