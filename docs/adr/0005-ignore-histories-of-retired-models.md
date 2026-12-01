# Ignore histories of retired models

Status: accepted.

Superseded by [ADR 0011](0011-serve-one-model-and-remove-the-bf16-profile.md).

## Decision

A stored conversation, or an assistant answer in it, tagged with a model that is no
longer supported is dropped when history is parsed. It is never relabeled as another
model.

Generated-image answers, left from the image generation feature retired on
2026-11-30, are dropped on parse as well; the rest of their conversation is kept.

A conversation saved without any model tag predates the 4-bit default and is treated
as BF16. An untagged answer takes the model of its conversation.

## Why

An answer's model label tells the reader which weights produced it. Relabeling a
retired model's answers as a supported model would state something false, and
the original cannot be recovered afterwards. Dropping the history loses text but
never misattributes it.

Untagged history is the exception because the tag was introduced after the BF16
deployment: its model is known to be BF16, not guessed.
