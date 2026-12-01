# Ignore histories of retired models

Status: accepted.

## Decision

A stored conversation, or an assistant answer in it, tagged with a model that is no
longer supported is dropped when history is parsed. It is never relabeled as another
model.

A conversation saved without any model tag predates the 4-bit default and is treated
as BF16. An untagged answer, such as a generated image, takes the model of its
conversation.

## Why

An answer's model label tells the reader which weights produced it. Relabeling a
retired model's answers as a supported model would state something false, and
the original cannot be recovered afterwards. Dropping the history loses text but
never misattributes it.

Untagged history is the exception because the tag was introduced after the BF16
deployment: its model is known to be BF16, not guessed.
