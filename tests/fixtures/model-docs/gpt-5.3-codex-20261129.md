<!-- Factual excerpts from https://developers.openai.com/api/docs/models/gpt-5.3-codex.md
Fetched 2026-11-29T15:29:37.111Z. Original table rows and capability wording preserved. -->

# GPT-5.3-Codex

Model ID: `gpt-5.3-codex`

Status: Deprecated

GPT-5.3-Codex supports `low`, `medium`, `high`, and `xhigh` reasoning effort settings.

## Model details

- Input modalities: text, image
- Output modalities: text
- 400,000 context window
- 128,000 max output tokens
- Reasoning token support

## Pricing

### Text tokens

| Metric | Price | Unit |
| --- | ---: | --- |
| Input | $1.75 | 1M tokens |
| Cached input | $0.175 | 1M tokens |
| Output | $14 | 1M tokens |

## Endpoints

| Endpoint | Route | Support |
| --- | --- | --- |
| Chat Completions | `v1/chat/completions` | Not supported |
| Responses | `v1/responses` | Supported |

## Supported features

- streaming
- structured_outputs
- function_calling
- image_input
- web_search
- prompt_caching
