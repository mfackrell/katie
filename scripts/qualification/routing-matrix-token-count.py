"""Count literal candidate text with the official model-mapped tokenizer.

This performs no inference. It does not count chat framing, conversation text,
tools or any other provider's tokens, and cannot establish billed usage.
Requires an independently installed tiktoken; never modifies app dependencies.
"""
import argparse
import hashlib
import json
from importlib.metadata import version
from pathlib import Path

import tiktoken


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True)
    parser.add_argument("--model", required=True)
    parser.add_argument("--output")
    args = parser.parse_args()
    inputs = json.loads(Path(args.input).read_text())
    if inputs.get("version") != "routing-candidate-texts-v1":
        raise ValueError("Expected exact candidate-text capture from the qualification CLI")
    # No guessed encoding fallback for unrecognized models.
    encoding = tiktoken.encoding_for_model(args.model)
    counts = {}
    for arm in ("baseline", "optimized"):
        text = inputs[arm]
        if not isinstance(text, str) or not text:
            raise ValueError("Both exact nonempty candidate payload strings are required")
        counts[arm] = {
            "tokens": len(encoding.encode(text, disallowed_special=())),
            "charactersUtf16": len(text.encode("utf-16-le")) // 2,
            "utf8Bytes": len(text.encode("utf-8")),
            "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        }
    report = {
        "version": "routing-candidate-token-count-v1",
        "model": args.model,
        "encoding": encoding.name,
        "tokenizer": "tiktoken",
        "tokenizerVersion": version("tiktoken"),
        "mappingSource": "https://github.com/openai/tiktoken/blob/main/tiktoken/model.py",
        "scope": "Literal serialized candidate text only, including complete matrix definitions and dictionaries; excludes shared routing instructions, conversation, tools and provider request framing.",
        "notMeasured": "Full provider input, other judges' tokenizer counts, billed usage, latency, cost, selection quality or answer quality.",
        "paidCalls": 0,
        **counts,
        "tokenReductionFraction": 1 - counts["optimized"]["tokens"] / counts["baseline"]["tokens"],
    }
    output = json.dumps(report, indent=2) + "\n"
    if args.output:
        Path(args.output).write_text(output)
    else:
        print(output, end="")


if __name__ == "__main__":
    main()
