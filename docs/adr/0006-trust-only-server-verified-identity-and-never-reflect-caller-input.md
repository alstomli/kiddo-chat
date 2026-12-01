# Trust only server-verified identity and never reflect caller-controlled input

Status: accepted.

Superseded by [ADR 0011](0011-serve-one-model-and-remove-the-bf16-profile.md).

Access is decided from the user returned by Supabase `auth.getUser()`, which is verified remotely. A user qualifies only when the email is confirmed, the account is not anonymous, and a Google identity carries a verified email equal to the account email. Editable `user_metadata` never grants access, and a Google identity for a different email is not enough. Advanced settings are decided from the canonical user ID that this verification returns, never from request metadata. A stored conversation describes a past request, so its adapter flag cannot grant access either.

The host the browser used is the destination for redirects and the origin comparison, taken from the HTTP `Host` header. In development Next may normalize the internal request URL to localhost, which would move the session cookie to a different host than the one the browser sent it to.

The auth callback redirects only to fixed local paths. It never reflects a caller-supplied `next` URL or provider error text, so a crafted link cannot steer the user or display attacker-chosen content. A failed code exchange or an auth outage ends on the same retryable sign-in page.

The request-scoped auth client does not write cookies. The proxy owns session refresh and its cookies, and a client that wrote them would have to be shared between requests; a fresh client is created for each request instead.

Registration capacity is advisory interface data. The database trigger enforces admission atomically. When capacity cannot be read the answer is unknown, and unknown capacity must never disable sign-in for an existing account.

A backend job whose idempotency is process-local cannot make an automatic repeat POST safe after a restart, so an image job is submitted again only after an explicit user submission.

A request deadline is measured from route entry. A later limit may only shorten the remaining budget. The protocol cannot express less than one second, so the remaining time is rounded up to that minimum; the exact outer deadline still aborts all upstream work, so the rounding never extends a request.
