# Tool-definition overhead (offline, deterministic)

Bytes of `tools/list` each mode sends to the model. Token columns are estimates (bytes ÷ 4); `npm run sweep` measures real tokens.

| API endpoints | Classic MCP bytes | Code Mode bytes | Classic ≈ tokens | Code Mode ≈ tokens | Classic ÷ Code Mode |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 20 | 7,354 | 1,167 | 1,839 | 292 | 6.3× |
| 60 | 23,014 | 1,496 | 5,754 | 374 | 15.4× |
| 100 | 33,744 | 1,497 | 8,436 | 374 | 22.5× |
| 200 | 69,123 | 1,497 | 17,281 | 374 | 46.2× |
| 300 | 102,127 | 1,497 | 25,532 | 374 | 68.2× |
| 500 | 157,927 | 1,497 | 39,482 | 374 | 105.5× |
