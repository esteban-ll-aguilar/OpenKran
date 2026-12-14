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
