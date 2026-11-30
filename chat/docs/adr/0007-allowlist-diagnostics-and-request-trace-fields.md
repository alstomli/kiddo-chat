# Allowlist diagnostics and request-trace fields at every trust boundary

Gateway diagnostic headers, timing events and request traces are parsed field by field into fixed shapes. Prompts, credentials and arbitrary upstream fields never enter the parsed value, so they cannot reach exports, copied records or the browser trace store. Request traces additionally reject hidden reasoning and transport secrets (authorization, cache salt, API keys, tokens, passwords, reasoning fields) at both the server stream check and the browser parse, because either side may be the first to see an unexpected upstream payload.

An unknown field is rejected rather than stripped for traces, so a new upstream field fails visibly and must be added to the allowlist deliberately. Diagnostic summaries are retained for the latest 100 requests, and full traces are evicted oldest first when the session exceeds its byte or count budget, with the eviction recorded on the trace.

## Consequences

Adding a field to the gateway diagnostics or trace payload requires changing the parser and its tests. Exports stay safe to share without scrubbing.
