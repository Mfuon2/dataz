# Issue #12277: reproducing local AI requests wrongly going through a proxy, via aliyun

On 2026-10-16, the pre-fix reproduction and post-fix verification were done on Windows by calling
`dataz_ai_provider::ai::build_ai_http_client()` directly.
The client build explicitly enables `reqwest/system-proxy` and pins reqwest 0.12.28 and hyper-util 0.1.20.
Other dependencies are pinned by this directory's own Cargo.lock; the main workspace dependencies are untouched.

## Topology and lifecycle

- `ssh aliyun` runs `remote_mock.py` in the server's memory; nothing is uploaded or installed.
- The model mock and the proxy mock (which returns 502) both bind random ports on the server's `127.0.0.1`.
- SSH forwards them to Windows `127.0.0.1` and `[::1]`, so client request addresses are still loopback.
- Each request starts a separate client process, and only that process gets the proxy environment variables.
- Each case records the HTTP status, TCP peer, and the server-side hit role/method/path.
- The mock exits when SSH stdin closes; the driver closes the tunnel and remote session in `finally`.

## Running

From the repository root in PowerShell 7 (needs a working Windows Rust toolchain):

```powershell
cargo build --offline --locked --manifest-path scripts\ai-proxy-12277\Cargo.toml --target-dir target\ai-proxy-12277
python scripts\ai-proxy-12277\run_proof.py
python scripts\ai-proxy-12277\run_proof.py --suite remaining
```

The default `--expect fixed` verifies the fixed behaviour; on pre-fix code use
`--expect baseline` to verify the old defect. The two suites are 13 environment-variable cases and 49 supplementary cases.
New reports go to `{fixed|baseline}-{environment|remaining}-results.json`
and do not overwrite the first-round historical reports listed below.

The local GNU toolchain needs extra linker environment. This build first ran the repository's existing
`target\sqlserver-7542-tools\rust-env.ps1`; that is not needed to run the client.

## Pre-fix results (historical evidence)

Run times, random ports and raw per-case evidence are in
`target/ai-proxy-12277/proof-results.json`.

| Scenario | Status | Actual server hits |
| --- | --- | --- |
| Process proxy variables cleared, AI proxy off | 200 | model 1, proxy 0 |
| HTTP_PROXY etc. set, AI proxy off, IPv4 | 502 | model 0, proxy 1 |
| Same, AI explicit proxy on but skipped for loopback | 502 | model 0, proxy 1 |
| Add exact NO_PROXY=127.0.0.1,localhost,::1 | 200 | model 1, proxy 0 |
| NO_PROXY=127.* | 502 | model 0, proxy 1 |
| NO_PROXY=127.0.0.0/8 | 200 | model 1, proxy 0 |
| Proxy variables set, target localhost | 502 | model 0, proxy 1 |
| Proxy variables set, target [::1] | 502 | model 0, proxy 1 |
| IPv6 with NO_PROXY=::1 | 200 | model 1, proxy 0 |
| Proxy variables set, POST stream=true | 502 | model 0, proxy 1 |
| Same, with exact NO_PROXY | 200 | model 1, proxy 0, SSE data received |
| Control: reqwest builder.no_proxy(), proxy variables kept | 200 | model 1, proxy 0 |
| Control: explicit proxy configured for a public domain | 502 | model 0, proxy 1 |

Driver exit code 0; all 13 scenarios behaved as expected.
An expected 502 means the defect was reproduced or controlled proxy routing was verified, not that a fix passed.

## Supplementary verification of system proxy and full AI entry points (pre-fix)

`--suite remaining` uses Windows `RegOverridePredefKey` to map HKCU for the **current test process only**
to a separate temporary volatile registry key. The underlying hyper-util still really reads
`ProxyEnable`, `ProxyServer` and `ProxyOverride` from
`Software\Microsoft\Windows\CurrentVersion\Internet Settings`. Other processes read the original registry,
and before/after snapshots confirm the machine's real proxy settings did not change.
See the [Microsoft documentation](https://learn.microsoft.com/en-us/windows/win32/api/winreg/nf-winreg-regoverridepredefkey) for the API's process isolation and restore semantics.

The supplementary matrix covers:

- Proxy variables cleared, Windows system proxy only; system proxy disabled as a control.
- ProxyOverride with no bypass rule, `127.*`, exact address, CIDR and localhost.
- IPv4/IPv6, streaming/non-streaming, NO_PROXY combined with system bypass rules.
- Two separate proxy mocks to tell the precedence of system, environment and explicit proxies apart.
- DBX's full `list_models_core`, `test_connection_core`, `complete` and `stream` entry points;
  each verifies system-proxy IPv4/IPv6 failure and direct success, and environment-proxy failure and direct success.
- Successful streaming entry points check that the parsed text is `ok` with a done chunk; non-streaming checks the result is `ok`.

Raw evidence is in `target/ai-proxy-12277/remaining-results.json`, the run log in
`target/ai-proxy-12277/remaining-run.log`.

The supplementary matrix actually ran **49 cases (25 routing combinations + 24 full AI entry points)**;
all 49 behaved as expected, driver exit code 0. With the 13 first-round cases, 62 scenarios were recorded.
"As expected" here includes successfully reproducing the defect and does not mean the production code was fixed.

| Supplementary check | Observed |
| --- | --- |
| No environment variables, system proxy on, ProxyOverride=127.* | 502, model 0, system proxy 1 |
| System bypass rule is an exact IPv4, IPv6 or IPv4 CIDR | 200, straight to the model |
| localhost in the system bypass list | 200; 502 after removing the bypass |
| System proxy off | direct 200 for both IPv4 and IPv6 |
| Exact environment NO_PROXY match, system proxy kept | direct 200 for both IPv4 and IPv6 |
| IPv4 with explicit proxy, exact system bypass match | explicit proxy skipped, model 200 |
| IPv6 with explicit proxy, even with an exact system bypass match | still hits the explicit proxy, 502 |
| Public target with both system and explicit proxies | hits the explicit proxy; without it, the system proxy |
| Both environment and system proxies | hits the environment proxy |
| Four full AI entry points, system proxy without a valid bypass or environment proxy without NO_PROXY | all fail, hit the proxy, model not hit |
| Four full AI entry points, exact system bypass or exact NO_PROXY | all succeed: model list, connection success, chat text and completion event |

Cleanup check: all three remote random ports refuse connections; 0 temporary `DBXIssue12277-*` keys remain under
`HKCU\Software`; the real system proxy settings match before and after.

## Pre-fix conclusion

The pre-fix implementation only skipped adding the explicit proxy and did not turn off automatic proxy discovery for local targets.
Turning the AI proxy off did not stop the request from using the environment proxy; the TCP peer and remote hit records together prove the route.
The exact NO_PROXY and no_proxy() controls prove the model and SSH forwarding work.

The first 13 cases only verify environment-variable proxies; the supplementary matrix verifies the Windows system proxy registry path.
The machine's real ProxyEnable value was 0, and the real Internet Settings and Clash configuration were not changed.
Temporary registry keys were only created in a dedicated namespace, and each test process restored the mapping and deleted its keys before exiting.

An IPv6 loopback detection gap was also confirmed: `reqwest::Url::host_str()` returns `[::1]` for IPv6, and
the old `host.parse::<IpAddr>()` does not accept the brackets, so local IPv6 addresses did not skip the explicit proxy.
Even with `::1` exactly in the system ProxyOverride, the explicit proxy still received these requests,
while IPv4 requests with the same configuration went direct. The raw results record both url_host and the proxy role actually hit.

The model list entry point decodes JSON first; when the proxy returns a plain-text 502, the error may show up as a JSON decode failure
rather than error text containing 502. Routing is confirmed from the server hit records, not just from error strings.

## Fix and acceptance

- When parsing an IPv6 host, strip matching brackets before checking whether the IP is loopback.
- For loopback targets, the client build calls `no_proxy()`, disabling environment, system and explicit proxies together.
- Non-loopback targets keep the existing proxy logic; no DNS lookups or automatic private-network bypass were added.
- Permanent regression tests use a separate child process and local model/proxy mocks; the test dependency explicitly enables system-proxy.
  They check response status, TCP peer, and model and proxy hit counts. On the old code the four loopback groups fail and the public control passes.

Post-fix acceptance evidence:

- `target/ai-proxy-12277/provider-tests-green.log`: full provider tests.
- `target/ai-proxy-12277/fixed-environment-results.json`: 13 environment-variable cases.
- `target/ai-proxy-12277/fixed-remaining-results.json`: 49 system proxy and full AI entry point cases.
- `target/ai-proxy-12277/regression-red.log`: pre-fix regression failures.

Expected after the fix: every loopback request goes straight to the model, plain requests return 200, and the four full AI entry points return correct data.
The public proxy control still returns the mock's 502 and hits the expected proxy, showing public proxy routing is preserved.
The existing `environment-over-system-priority` scenario also targets a loopback address, so after the fix it goes direct
and no longer asserts environment proxy precedence; public environment/explicit proxy precedence is verified by the permanent regression tests.

Actual post-fix results: 266 unit tests and 5 real-request regression groups pass.
4 existing ignored tests remain; 1 more ignored item is the child-process entry point started explicitly by its parent test.
Both aliyun acceptance rounds **passed 13/13 + 49/49**, and the old reproduction results are kept as they were.
All local requests hit the model rather than the proxy, all four full AI entry points succeed, and the public proxy control keeps its behaviour.
An independent code review found no correctness issues.

`target/ai-proxy-12277/fixed-cleanup-verification.json` records the cleanup check:
real proxy settings unchanged, 0 temporary registry keys, and the remote mock and local tunnel ports all closed.

The first-round streaming cases only call the real builder; the supplementary matrix calls the full chat stream parsing entry point.
None of the 62 cases above touched a real Clash/TUN; the real FlClash verification follows in the next section.

## Real FlClash verification with network settings left as they were

The machine ran FlClash.exe (PID 11604) and FlClashCore.exe (PID 4756),
with the core listening on `127.0.0.1:10433`. During the test the real Windows `ProxyEnable=0`,
the test terminal's HTTP_PROXY/HTTPS_PROXY pointed at that port, and the original NO_PROXY included loopback addresses.

```powershell
python scripts\ai-proxy-12277\run_proof.py --suite real-clash --real-proxy http://127.0.0.1:10433
```

All 30 cases passed:

- 1 reqwest control forced through the real proxy: TCP peer `127.0.0.1:10433`,
  FlClash forwarded the request to the model and returned 200. This control does not call the DBX builder.
- 12 real DBX requests: IPv4, localhost and IPv6, each covering the inherited environment,
  a child process whose proxy points at the real FlClash with NO_PROXY removed, an explicit proxy, and the system proxy read path.
- 5 extra combinations: environment NO_PROXY=127.*, IPv4/IPv6 with no system bypass rule,
  and stream=true requests for both IP versions.
- 12 full AI entry points: model list, connection test, plain chat and streaming chat, covering
  environment proxy IPv4, system proxy IPv4 and explicit proxy IPv6, all returning correct content.

After the fix, the TCP peer of every plain request is the model forwarding port, not the real Clash port;
every DBX request hit the model exactly once. Streaming entry points parsed `ok` and the done event.
The system proxy cases only map the isolated registry inside the test process, which points at the **real FlClash** when enabled;
the real Windows proxy switch was not changed.

The test did not quit/restart FlClash or switch nodes, system proxy or TUN.
Before/after snapshots confirm the FlClash processes and their creation times, ownership of port 10433, and the real proxy settings are unchanged.
The remote service, local model forwarding and temporary registry were cleaned up.

Evidence:

- `target/ai-proxy-12277/fixed-real-clash-results.json`: raw results for the 30 cases.
- `target/ai-proxy-12277/real-clash-state-before.json` and `real-clash-state-after.json`: state snapshots.
- `target/ai-proxy-12277/real-clash-verification.json`: results, configuration consistency and cleanup check.

Limits: the local FlClash returned 200 for the forced-proxy control, so this round did not reproduce the reported 502;
it verifies that after the fix local requests really bypass the running Clash.
The 30 cases did not use the DBX desktop GUI, a real model, an API key or database connections, and did not verify toggling TUN.

## Windows desktop GUI verification (2026-10-17 to 2026-10-18)

Used a local Tauri desktop build with the fix, connected to the real Rust backend and the Vite dev frontend,
with the data directory and WebView profile isolated under `target/ai-proxy-12277/`. The model was a local HTTP/SSE mock
with no real API key; a temporary SQLite database only provided the connection context the AI assistant requires.

- IPv4: `http://127.0.0.1:13937/v1`, AI explicit proxy off.
- IPv6: `http://[::1]:13938/v1`, AI explicit proxy on and pointing at the non-listening `http://127.0.0.1:1`.
- The test app's HTTP_PROXY/HTTPS_PROXY/ALL_PROXY pointed at the real FlClash `127.0.0.1:10433`,
  with NO_PROXY removed for that child process; the global environment and FlClash configuration were not changed.
- Both groups passed GUI model discovery, connection test, saving the configuration and Ask streaming chat; the chat showed
  `DBX_GUI_12277_OK: local model responded successfully.`.
- Model request logs and socket sampling of the app process together confirm direct connections to `127.0.0.1:13937` / `::1:13938`.
  The app's background update check also connects through the proxy, so a 10433 connection anywhere in the app does not show how AI requests are routed.

The build command was `cargo build --offline -p dataz --no-default-features --features sqlite-bundled`.
This slim build does not enable os-keyring, so saving a non-empty proxy configuration first failed with KEY_PROVIDER_UNAVAILABLE;
after giving the test process its own DATAZ_SECRET_KEY_FILE, saving worked, and after a restart the IPv6 configuration and chat verification passed.
Another launch failed with 0xC0000135 because the build dependencies' DLL search path was missing; it started normally after restoring the build environment's PATH.
Both were test build environment fixes; no further production code changes were made.

Evidence is in `target/ai-proxy-12277/`:

- `gui-evidence/`: screenshots and matching UIA text for IPv4/IPv6 connection success, model lists and chat replies.
- `gui-mock-requests.jsonl` and `gui-desktop-network.jsonl`: requests and actual TCP connection records.
- `gui-verification.json`: result summary; `gui-cleanup.json`: cleanup check.

The test app, model mock, Vite and monitoring processes have exited, nothing is left listening on 1420/13937/13938,
and the real FlClash listener on 10433 is still there. Because the run spanned two days, constant PIDs were not an acceptance condition.
This round did not switch system proxy, nodes or TUN, and did not use a real model; the GUI covers streaming chat,
and non-streaming chat is still covered by the core entry point tests above.
