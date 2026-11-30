# Never import legacy anonymous history into accounts

Status: accepted.

## Decision

Browser history stored before accounts existed lives under anonymous storage keys.
Account storage keys are derived from the signed-in user ID and never read those
legacy keys. Legacy conversations stay in the browser that created them and are not
copied into any account, including the first account that signs in there.

## Why

An anonymous key has no owner. Importing it would attach one person's local
conversations to whoever signs in next on a shared browser, and the move cannot be
undone once the conversations reach cloud history. Keeping the two key spaces
separate also keeps account storage free of unverified data.

Creating an account storage key without a user ID throws instead of falling back to
the legacy key. ADR 0002 sets the same rule for cloud history.
