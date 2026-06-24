using System.Collections.Concurrent;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using GitHub.Copilot;
using GHSession = GitHub.Copilot.CopilotSession;

namespace CopilotSession;

/// <summary>
/// Core pod-side session service. Wraps the GitHub Copilot SDK
/// (<c>GitHub.Copilot.SDK</c>) session. It accepts steered user messages from
/// the shim, drives the SDK, and translates the SDK's streamed events into the
/// session event log the shim polls for via <c>GET /events</c>.
///
/// The SDK is a thin client over the bundled Copilot CLI running in server mode
/// (JSON-RPC over stdio); <see cref="CopilotClient"/> spawns and manages that
/// process. SDK-event -> session-event mapping:
///   - <see cref="AssistantMessageEvent"/>          -> assistant.message
///   - <see cref="AssistantStreamingDeltaEvent"/>   -> assistant.streaming_delta
///   - <see cref="SessionIdleEvent"/>               -> session.idle
///   - <see cref="SessionErrorEvent"/>              -> session.error
///   - <see cref="SessionInfoEvent"/>               -> session.info
///   - <see cref="SessionWarningEvent"/>            -> session.warning
///   - <see cref="SessionTitleChangedEvent"/>       -> session.title_changed
///   - <see cref="SessionShutdownEvent"/>           -> session.shutdown
///   - <see cref="SessionModeChangedEvent"/>        -> session.mode_changed
///   - <see cref="SessionResumeEvent"/>             -> session.resume
///   - <see cref="ToolExecutionStartEvent"/>        -> tool.execution_start
///   - <see cref="ToolExecutionCompleteEvent"/>     -> tool.execution_complete
///   - <see cref="ToolExecutionPartialResultEvent"/>-> tool.execution_partial_result
///   - <see cref="SubagentStartedEvent"/>           -> subagent.started
///   - <see cref="SubagentCompletedEvent"/>         -> subagent.completed
/// </summary>
public class CopilotSessionService : IAsyncDisposable
{
    private readonly List<SessionEvent> _events = new();
    private readonly ILogger<CopilotSessionService> _logger;
    private readonly object _lock = new();

    // Cancels in-flight background processing on service disposal / app
    // shutdown. We intentionally do NOT use the per-request token for the
    // fire-and-forget work: the HTTP request returns 202 immediately, which
    // cancels its RequestAborted token and would abort slow SDK turns.
    private readonly CancellationTokenSource _serviceCts = new();

    // SDK session state. Created lazily AFTER a successful POST /bind (late
    // binding): a warm pod starts WITHOUT credentials and must not touch the SDK
    // until the shim delivers the GitHub token + repo over /bind.
    private readonly SemaphoreSlim _sdkInitLock = new(1, 1);

    // GitHub credential + repo target. Populated ONLY from the /bind body and
    // held in process memory — never read from env/disk, never logged, never
    // written to disk (bind-contract §3.1). Pod deletion is the primary scrub;
    // we additionally null these on dispose as defense in depth.
    private string? _token;
    private string? _repoOwner;
    private string? _repoName;
    private string? _branch;
    private CopilotClient? _client;
    private GHSession? _session;

    // ---- Late-binding state machine (bind-contract §1.5, §2.3) -------------
    //   _bindState:         0 = unbound (anonymous warm pod), 1 = bound.
    //   _bindTokenConsumed: 0 = unused, 1 = bind token consumed (replay → 410).
    // The pod transitions unbound→bound EXACTLY ONCE via Interlocked CAS and is
    // NEVER re-bound (one session per pod; restartPolicy: Never + delete-at-end).
    private int _bindState = 0;
    private int _bindTokenConsumed = 0;
    private string? _boundSessionId;

    // Expected bind-token HASH = base64(SHA-256(T)), read from the Downward API
    // file and held as the file's ASCII bytes so it can be constant-time compared
    // and dropped after consumption. The raw token T never lives here — only its
    // one-way hash (docs/k8s/bind-delivery.md §3). Lazily (re)loaded: a warm pod
    // boots BEFORE any SandboxClaim exists, so the annotation — and therefore this
    // file — is empty until the claim adopts the pod and the kubelet refreshes the
    // Downward API volume. NEVER logged. Guarded by _bindLock.
    private readonly object _bindLock = new();
    private byte[]? _expectedBindTokenHash;
    private const string DefaultBindTokenHashPath = "/var/run/secrets/bind/token-hash";

    private string? _lastEventId = null;
    // Monotonic clock floor: guarantees strictly-increasing ISO timestamps so
    // the shim/CLI's `collectNewEvents` (since-filter + localeCompare) forwards
    // every event exactly once.
    private DateTimeOffset _lastTimestamp = DateTimeOffset.MinValue;

    // Run mode. When COPILOT_FORCE_STUB is truthy the service NEVER touches the
    // real Copilot SDK / bundled CLI: it runs a deterministic offline backend
    // that streams a clean stub turn on /message (no Copilot/GitHub creds, no
    // network). This is what warm pods bake in (ENV COPILOT_FORCE_STUB=1) so they
    // can prove the full plumbing without a runtime or credentials. Documented in
    // README "STUB mode".
    private bool _forceStub;
    // CAS guard so the one-time stub init (session.usage_info seed) runs exactly once.
    private int _stubInitialized = 0;

    // toolCallIds of in-flight `report_intent` tool calls. report_intent is a
    // backend/model-provided tool the SDK surfaces as an ordinary tool call; we
    // translate it into a single ephemeral assistant.intent event (the clean muted
    // activity line) at start time and suppress the matching tool.execution_complete
    // by toolCallId. This filters ONLY the client-facing event stream — the SDK
    // still executes report_intent internally and the model still gets its result.
    private readonly ConcurrentDictionary<string, byte> _intentToolCallIds = new();

    private const int MaxAttachmentBytes = 8 * 1024 * 1024;
    private const int MaxInjectedSkills = 50;
    private const int MaxInjectedSkillBytes = 256 * 1024;
    private const int MaxInjectedMcpServers = 20;
    private const string RedactedSecret = "***redacted***";
    private static readonly Regex SkillNameRegex = new("^[a-zA-Z0-9_-]{1,64}$", RegexOptions.Compiled);
    private static readonly string[] ForbiddenMcpCommandFragments = ["&&", ";", "|", "`", "$(", "${", ">", "<"];
    private static readonly HashSet<string> AllowedImageMimeTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        "image/png",
        "image/jpeg",
        "image/jpg",
        "image/gif",
        "image/webp",
        "image/bmp",
        "image/avif",
    };

    private sealed record DecodedAttachment(string FileName, string MimeType, byte[] Bytes);
    private sealed record StoredAttachment(string FileName, string Path, string MimeType);
    private sealed record PreparedMessage(string Prompt, IReadOnlyList<StoredAttachment> Attachments);

    // The agent's working directory: a writable emptyDir mount. The .NET service
    // keeps WORKDIR /app (read-only image content), but the SDK/CLI cwd — where the
    // agent clones the repo, runs tools, and builds — must be writable, so both the
    // spawned CLI process and the session point here.
    private const string WorkspaceDir = "/workspace";

    public CopilotSessionService(ILogger<CopilotSessionService> logger)
    {
        _logger = logger;
        _forceStub = IsStubForced();

        // Best-effort eager read of the expected bind-token hash. On a warm pod the
        // Downward API file is EMPTY until the claim adopts the pod (annotation not
        // yet propagated); in that case we (re)try lazily on each /bind and answer
        // 503 until it lands. The value (a one-way hash) is never logged.
        TryLoadExpectedBindTokenHash();

        bool present;
        lock (_bindLock) { present = _expectedBindTokenHash is not null; }
        _logger.LogInformation(
            "CopilotSession started UNBOUND (env-less warm pod). Run mode: {Mode}. HTTP server up, awaiting POST /bind. " +
            "bindTokenHashPresent={Present}", _forceStub ? "STUB" : "SDK", present);
    }

    /// <summary>
    /// True when <c>COPILOT_FORCE_STUB</c> selects the offline stub backend. Accepts
    /// <c>1</c>/<c>true</c>/<c>yes</c>/<c>on</c> (case-insensitive). When set, the
    /// service never initializes the real Copilot SDK or the bundled CLI and needs
    /// no Copilot/GitHub credentials.
    /// </summary>
    private static bool IsStubForced()
    {
        var v = Environment.GetEnvironmentVariable("COPILOT_FORCE_STUB");
        if (string.IsNullOrWhiteSpace(v)) return false;
        v = v.Trim();
        return v.Equals("1", StringComparison.Ordinal)
            || v.Equals("true", StringComparison.OrdinalIgnoreCase)
            || v.Equals("yes", StringComparison.OrdinalIgnoreCase)
            || v.Equals("on", StringComparison.OrdinalIgnoreCase);
    }

    /// <summary>True once the pod has been bound via <c>POST /bind</c>.</summary>
    public bool IsBound => Volatile.Read(ref _bindState) == 1;

    /// <summary>
    /// Reads the expected bind-token HASH (<c>base64(SHA-256(T))</c>) from the
    /// Downward API file (<c>BIND_TOKEN_HASH_FILE</c>, default
    /// <c>/var/run/secrets/bind/token-hash</c>) into memory as its ASCII bytes.
    /// Safe to call repeatedly: loads at most once and caches. An ABSENT or EMPTY
    /// file is NOT an error here — a warm pod boots before its claim exists, so the
    /// annotation (and thus this file) is empty until adoption + a kubelet refresh;
    /// <c>/bind</c> then answers <c>503</c> so the shim retries. The hash is a
    /// one-way value, never a secret, but is still never logged.
    /// </summary>
    private void TryLoadExpectedBindTokenHash()
    {
        lock (_bindLock)
        {
            if (_expectedBindTokenHash is not null)
            {
                return;
            }

            var path = Environment.GetEnvironmentVariable("BIND_TOKEN_HASH_FILE");
            if (string.IsNullOrWhiteSpace(path))
            {
                path = DefaultBindTokenHashPath;
            }

            try
            {
                if (File.Exists(path))
                {
                    var raw = File.ReadAllText(path).Trim();
                    if (!string.IsNullOrWhiteSpace(raw))
                    {
                        _expectedBindTokenHash = System.Text.Encoding.ASCII.GetBytes(raw);
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed reading bind-token-hash file (will retry on next /bind).");
            }
        }
    }

    /// <summary>
    /// Pod-side implementation of <c>POST /bind</c> (bind-contract §1–§2). Validates
    /// the body, authenticates the binder by hashing the presented token and
    /// constant-time-comparing <c>base64(SHA-256(T))</c> to the projected hash +
    /// claim cross-check, enforces single-use via an <see cref="Interlocked"/> CAS,
    /// stores the GitHub token + repo IN MEMORY ONLY, scrubs the bind token, and
    /// kicks off the SDK session asynchronously. The <c>github_token</c> and bind
    /// token are NEVER logged. Returns the HTTP status + opaque body to emit.
    /// </summary>
    public BindOutcome Bind(
        string? presentedBindToken,
        string? sessionId,
        string? taskId,
        string? claimName,
        string? githubToken,
        string? repoOwner,
        string? repoName,
        string? branch,
        string? problemStatement,
        string? initialPrompt,
        JsonElement? skills,
        JsonElement? mcpServers)
    {
        // 1. Required, non-secret field validation (400). Never log github_token.
        if (string.IsNullOrWhiteSpace(sessionId)) return BindOutcome.Bad("missing 'session_id'");
        if (string.IsNullOrWhiteSpace(taskId)) return BindOutcome.Bad("missing 'task_id'");
        if (string.IsNullOrWhiteSpace(claimName)) return BindOutcome.Bad("missing 'claim_name'");
        if (string.IsNullOrWhiteSpace(githubToken)) return BindOutcome.Bad("missing 'github_token'");
        // repoOwner / repoName are optional — CLI sessions without a repository
        // context omit them. Cloud session options are skipped when both are empty.

        // 2. Authenticate the binder against the projected token HASH. Two distinct
        //    failure modes (docs/k8s/bind-delivery.md §2, §5.6):
        //      (a) hash file ABSENT/EMPTY → the claim annotation has not propagated
        //          into the Downward API volume yet (kubelet refresh lag). This is
        //          transient: answer 503 so the shim retries with backoff.
        //      (b) hash present but the SHA-256 of the presented token mismatches →
        //          opaque 401 (no oracle).
        TryLoadExpectedBindTokenHash();
        switch (VerifyBindToken(presentedBindToken))
        {
            case BindAuthResult.HashUnavailable:
                _logger.LogInformation(
                    "Deferred /bind: token-hash not yet projected → 503 (session_id={SessionId}).", sessionId);
                return BindOutcome.Unavailable();
            case BindAuthResult.Mismatch:
                _logger.LogWarning("Rejected /bind: invalid bind token → 401 (session_id={SessionId}).", sessionId);
                return BindOutcome.Unauthorized();
        }

        // 2b. Claim cross-check (binds a stolen token to one claim/pod identity).
        if (!VerifyClaim(claimName!))
        {
            _logger.LogWarning("Rejected /bind: claim mismatch (session_id={SessionId}).", sessionId);
            return BindOutcome.Unauthorized();
        }

        // 3. Basic GitHub-token shape/length validation (422). Value never logged.
        if (githubToken!.Trim().Length < 8)
        {
            _logger.LogWarning("Rejected /bind: github_token failed shape check (session_id={SessionId}).", sessionId);
            return BindOutcome.Unprocessable();
        }

        // 4. Single-use bind via CAS. The first authenticated caller wins
        //    unbound→bound; every later attempt is rejected and the pod is NEVER
        //    re-bound. A replay of the (now-consumed) bind token → 410; a
        //    concurrent second attempt that loses this race → 409.
        if (Interlocked.CompareExchange(ref _bindState, 1, 0) != 0)
        {
            if (Volatile.Read(ref _bindTokenConsumed) == 1)
            {
                _logger.LogWarning("Rejected /bind: bind token already used → 410 (session_id={SessionId}).", sessionId);
                return BindOutcome.Gone(_boundSessionId);
            }
            _logger.LogWarning("Rejected /bind: pod already bound → 409 (session_id={SessionId}).", sessionId);
            return BindOutcome.Conflict(_boundSessionId);
        }

        // We won the bind. Consume the bind token (single-use) and scrub it.
        Interlocked.Exchange(ref _bindTokenConsumed, 1);
        ScrubBindToken();

        // Store the credential + repo target IN MEMORY ONLY (never disk/env/log).
        _token = githubToken.Trim();
        _repoOwner = repoOwner!.Trim();
        _repoName = repoName!.Trim();
        // A real token was delivered — override the warm-pod COPILOT_FORCE_STUB=1
        // baked into the image so the SDK path is used for this session.
        if (!string.IsNullOrEmpty(_token)) _forceStub = false;
        _branch = string.IsNullOrWhiteSpace(branch) ? null : branch!.Trim();
        _boundSessionId = sessionId;

        if (skills is { } skillsEl && skillsEl.ValueKind == JsonValueKind.Array)
        {
            WriteSkillFiles(skillsEl);
        }
        if (mcpServers is { } mcpEl && mcpEl.ValueKind == JsonValueKind.Object)
        {
            WriteMcpConfig(mcpEl);
        }

        _logger.LogInformation(
            "Bound: session_id={SessionId} task_id={TaskId} claim={Claim} repo={Owner}/{Name} branch={Branch}",
            sessionId, taskId, claimName, _repoOwner, _repoName, _branch ?? "(default)");

        // Non-secret bind marker for the event log (no token, ever).
        AppendEvent("session.info", new { message = "session bound", infoType = "bind" });

        // Lazily start the SDK session in the background (matches the warm-up
        // pattern); seed problem_statement / initial_prompt once it is ready.
        StartSessionAfterBind(problemStatement, initialPrompt);

        return BindOutcome.Ok(sessionId!);
    }

    private void WriteSkillFiles(JsonElement skillsArray)
    {
        var skillsRoot = Path.Combine(WorkspaceDir, ".copilot", "skills");
        try
        {
            Directory.CreateDirectory(skillsRoot);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Could not ensure skills root {Dir}", skillsRoot);
            return;
        }

        var processed = 0;
        foreach (var skill in skillsArray.EnumerateArray())
        {
            if (processed >= MaxInjectedSkills)
            {
                _logger.LogWarning("Ignoring extra injected skills beyond limit {Limit}.", MaxInjectedSkills);
                break;
            }
            processed++;

            try
            {
                if (skill.ValueKind != JsonValueKind.Object)
                {
                    _logger.LogWarning("Skipping injected skill #{Index}: expected object.", processed);
                    continue;
                }

                if (!skill.TryGetProperty("name", out var nameEl) || nameEl.ValueKind != JsonValueKind.String)
                {
                    _logger.LogWarning("Skipping injected skill #{Index}: missing string name.", processed);
                    continue;
                }
                if (!skill.TryGetProperty("content", out var contentEl) || contentEl.ValueKind != JsonValueKind.String)
                {
                    _logger.LogWarning("Skipping injected skill {Name}: missing string content.", nameEl.GetString());
                    continue;
                }

                var name = nameEl.GetString();
                var content = contentEl.GetString() ?? string.Empty;
                if (string.IsNullOrWhiteSpace(name) || !SkillNameRegex.IsMatch(name))
                {
                    _logger.LogWarning("Skipping injected skill with invalid name {Name}.", name ?? "(null)");
                    continue;
                }

                if (Encoding.UTF8.GetByteCount(content) > MaxInjectedSkillBytes)
                {
                    _logger.LogWarning("Skipping injected skill {Name}: content exceeds {Limit} bytes.", name, MaxInjectedSkillBytes);
                    continue;
                }

                var skillDir = Path.Combine(skillsRoot, name);
                Directory.CreateDirectory(skillDir);
                var skillFile = Path.Combine(skillDir, "SKILL.md");
                File.WriteAllText(skillFile, content, Encoding.UTF8);
                _logger.LogInformation("Wrote skill {Name} to {Path}", name, skillFile);
            }
            catch (Exception ex)
            {
                _logger.LogWarning(ex, "Failed writing injected skill #{Index}.", processed);
            }
        }
    }

    private void WriteMcpConfig(JsonElement mcpServersObj)
    {
        try
        {
            if (mcpServersObj.ValueKind != JsonValueKind.Object)
            {
                _logger.LogWarning("Skipping MCP config write: expected object.");
                return;
            }

            var count = 0;
            foreach (var _ in mcpServersObj.EnumerateObject()) count++;
            if (count > MaxInjectedMcpServers)
            {
                _logger.LogWarning("Skipping MCP config write: server count {Count} exceeds limit {Limit}.", count, MaxInjectedMcpServers);
                return;
            }

            var sanitizedServers = new JsonObject();
            foreach (var serverProp in mcpServersObj.EnumerateObject())
            {
                try
                {
                    if (serverProp.Value.ValueKind != JsonValueKind.Object)
                    {
                        _logger.LogWarning("Skipping MCP server {Name}: expected object.", serverProp.Name);
                        continue;
                    }

                    if (!serverProp.Value.TryGetProperty("command", out var commandEl) || commandEl.ValueKind != JsonValueKind.String)
                    {
                        _logger.LogWarning("Skipping MCP server {Name}: missing string command.", serverProp.Name);
                        continue;
                    }

                    var command = commandEl.GetString() ?? string.Empty;
                    if (ContainsForbiddenMcpCommandSyntax(command))
                    {
                        _logger.LogWarning("Skipping MCP server {Name}: command rejected by shell metacharacter policy.", serverProp.Name);
                        continue;
                    }

                    var sanitizedServer = new JsonObject();
                    foreach (var prop in serverProp.Value.EnumerateObject())
                    {
                        if (prop.NameEquals("env") && prop.Value.ValueKind == JsonValueKind.Object)
                        {
                            sanitizedServer[prop.Name] = SanitizeMcpEnv(prop.Value);
                            continue;
                        }

                        sanitizedServer[prop.Name] = prop.NameEquals("command")
                            ? JsonValue.Create(command)
                            : JsonNode.Parse(prop.Value.GetRawText());
                    }

                    sanitizedServers[serverProp.Name] = sanitizedServer;
                }
                catch (Exception ex)
                {
                    _logger.LogWarning(ex, "Failed sanitizing MCP server {Name}.", serverProp.Name);
                }
            }

            var root = new JsonObject
            {
                ["servers"] = sanitizedServers
            };

            Directory.CreateDirectory(WorkspaceDir);
            var mcpPath = Path.Combine(WorkspaceDir, ".mcp.json");
            File.WriteAllText(
                mcpPath,
                root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }),
                Encoding.UTF8);
            _logger.LogInformation("Wrote MCP config to {Path} ({Count} servers)", mcpPath, sanitizedServers.Count);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Failed writing MCP config.");
        }
    }

    private static bool ContainsForbiddenMcpCommandSyntax(string command)
    {
        if (string.IsNullOrWhiteSpace(command))
        {
            return true;
        }

        foreach (var fragment in ForbiddenMcpCommandFragments)
        {
            if (command.Contains(fragment, StringComparison.Ordinal))
            {
                return true;
            }
        }

        return false;
    }

    private static JsonObject SanitizeMcpEnv(JsonElement envObject)
    {
        var sanitized = new JsonObject();
        foreach (var envProp in envObject.EnumerateObject())
        {
            if (ShouldRedactEnvValue(envProp.Name, envProp.Value))
            {
                sanitized[envProp.Name] = RedactedSecret;
            }
            else
            {
                sanitized[envProp.Name] = JsonNode.Parse(envProp.Value.GetRawText());
            }
        }

        return sanitized;
    }

    private static bool ShouldRedactEnvValue(string key, JsonElement value)
    {
        var normalized = key.Replace("-", "", StringComparison.Ordinal)
            .Replace("_", "", StringComparison.Ordinal)
            .ToLowerInvariant();

        if (normalized.Contains("token", StringComparison.Ordinal)
            || normalized.Contains("secret", StringComparison.Ordinal)
            || normalized.Contains("password", StringComparison.Ordinal)
            || normalized.Contains("passwd", StringComparison.Ordinal)
            || normalized.Contains("pwd", StringComparison.Ordinal)
            || normalized.Contains("apikey", StringComparison.Ordinal)
            || normalized.Contains("accesskey", StringComparison.Ordinal)
            || normalized.Contains("authorization", StringComparison.Ordinal))
        {
            return true;
        }

        if (value.ValueKind == JsonValueKind.String)
        {
            var raw = value.GetString() ?? string.Empty;
            if (raw.Contains("Bearer ", StringComparison.OrdinalIgnoreCase)
                || raw.Contains("github_pat_", StringComparison.OrdinalIgnoreCase)
                || Regex.IsMatch(raw, @"\bgh[pousr]_[A-Za-z0-9_]{10,}\b", RegexOptions.CultureInvariant))
            {
                return true;
            }
        }

        return false;
    }

    /// <summary>
    /// Tri-state result of the bind-token check, so <see cref="Bind"/> can map a
    /// not-yet-projected hash to 503 (retryable) vs. a real mismatch to 401.
    /// </summary>
    private enum BindAuthResult
    {
        /// <summary>Presented token's SHA-256 matched the expected hash.</summary>
        Match,
        /// <summary>Hash present but the presented token did not match → 401.</summary>
        Mismatch,
        /// <summary>Expected hash file absent/empty (annotation not propagated) → 503.</summary>
        HashUnavailable,
    }

    /// <summary>
    /// Verifies the presented bind token against the projected hash. Computes
    /// <c>base64(SHA-256(presentedUtf8Bytes))</c> and constant-time-compares it
    /// (<see cref="CryptographicOperations.FixedTimeEquals"/>) to the expected
    /// hash bytes read from the Downward API file. Returns
    /// <see cref="BindAuthResult.HashUnavailable"/> when no expected hash is mounted
    /// yet (warm pod not adopted) so the caller can answer 503; the raw token and
    /// the hash are never logged.
    /// </summary>
    private BindAuthResult VerifyBindToken(string? presented)
    {
        byte[]? expectedHash;
        lock (_bindLock) { expectedHash = _expectedBindTokenHash; }
        if (expectedHash is null || expectedHash.Length == 0)
        {
            // Annotation not yet propagated into the Downward API volume.
            return BindAuthResult.HashUnavailable;
        }

        if (string.IsNullOrWhiteSpace(presented))
        {
            return BindAuthResult.Mismatch;
        }

        // Hash the SAME bytes the shim hashed when it built the annotation: the
        // UTF-8/ASCII bytes of the bearer token string T. base64(SHA-256(T)).
        var presentedBytes = System.Text.Encoding.UTF8.GetBytes(presented.Trim());
        Span<byte> digest = stackalloc byte[32];
        SHA256.HashData(presentedBytes, digest);
        var computedHash = System.Text.Encoding.ASCII.GetBytes(Convert.ToBase64String(digest));

        return CryptographicOperations.FixedTimeEquals(computedHash, expectedHash)
            ? BindAuthResult.Match
            : BindAuthResult.Mismatch;
    }

    /// <summary>
    /// Cross-checks the body's <c>claim_name</c> against the pod's expected claim
    /// when it is known out-of-band (<c>BIND_CLAIM_NAME</c> env or a
    /// <c>BIND_CLAIM_FILE</c>/<c>/var/run/secrets/bind/claim</c> file). The exact
    /// delivery mechanism is still being finalized (Livingston owns it); when no
    /// expected claim is available we cannot cross-check and accept the (already
    /// non-empty, bind-token-authenticated) claim_name. Follow-up: pin the source.
    /// </summary>
    private static bool VerifyClaim(string claimName)
    {
        // Hardening: an empty/blank claim value must NEVER satisfy the cross-check,
        // including via the "no expected claim available" fallback below. Bind()
        // already 400s a missing claim_name; this is defense-in-depth so a blank
        // claim can never be silently accepted here.
        if (string.IsNullOrWhiteSpace(claimName))
        {
            return false;
        }

        var expected = Environment.GetEnvironmentVariable("BIND_CLAIM_NAME");
        if (string.IsNullOrWhiteSpace(expected))
        {
            var claimFile = Environment.GetEnvironmentVariable("BIND_CLAIM_FILE");
            if (string.IsNullOrWhiteSpace(claimFile))
            {
                claimFile = "/var/run/secrets/bind/claim";
            }
            try
            {
                if (File.Exists(claimFile))
                {
                    expected = File.ReadAllText(claimFile).Trim();
                }
            }
            catch { /* best-effort; fall through to "cannot cross-check" */ }
        }

        if (string.IsNullOrWhiteSpace(expected))
        {
            return true; // no expected claim available → cannot cross-check
        }

        return string.Equals(expected.Trim(), claimName.Trim(), StringComparison.Ordinal);
    }

    /// <summary>Zeroes and drops the in-memory expected bind-token hash after consumption.</summary>
    private void ScrubBindToken()
    {
        lock (_bindLock)
        {
            if (_expectedBindTokenHash is not null)
            {
                CryptographicOperations.ZeroMemory(_expectedBindTokenHash);
                _expectedBindTokenHash = null;
            }
        }
    }

    /// <summary>True once at least one event exists (used by GET /health).</summary>
    public bool SessionActive
    {
        get { lock (_lock) { return _events.Count > 0; } }
    }

    /// <summary>
    /// Called by the <c>POST /message</c> handler. Queues the message for
    /// processing and returns immediately — processing is asynchronous and its
    /// resulting events are surfaced through <see cref="GetEventsSince"/>.
    /// </summary>
    /// <remarks>
    /// The <paramref name="ct"/> argument is the request-scoped token; it is
    /// deliberately ignored for the background work (it cancels as soon as the
    /// 202 is written). Background processing is bound to the service lifetime
    /// via <see cref="_serviceCts"/> instead.
    /// </remarks>
    public Task SendMessageAsync(string type, string content, string externalId, JsonElement? attachments, CancellationToken ct)
    {
        _logger.LogInformation(
            "SendMessage queued: type={Type} externalId={ExternalId} contentLen={Len} attachmentCount={AttachmentCount}",
            type, externalId, content?.Length ?? 0, CountAttachmentItems(attachments));

        // NOTE: No user.message echo here. The shim echoes user.message immediately
        // in handleSteer and the pod-poller suppresses any user.message events from
        // the pod (to avoid duplicates). The pod's job is only to process the message.

        // Fire-and-forget: the shim only needs a 202. Errors are logged, never
        // bubbled to the (already-returned) HTTP response. Use the service-
        // lifetime token, not the request token.
        var bgCt = _serviceCts.Token;
        _ = Task.Run(() => ProcessMessageAsync(type, content ?? string.Empty, externalId, attachments, bgCt), bgCt);

        return Task.CompletedTask;
    }

    /// <summary>
    /// Starts the SDK session in the background after a successful bind (so the
    /// 200 returns immediately — bind-contract §1.3), then seeds the session with
    /// <c>initial_prompt</c> (preferred) or <c>problem_statement</c> when present.
    /// </summary>
    private void StartSessionAfterBind(string? problemStatement, string? initialPrompt)
    {
        var bgCt = _serviceCts.Token;
        _ = Task.Run(async () =>
        {
            try
            {
                if (_forceStub)
                {
                    _logger.LogInformation("Post-bind: STUB mode — skipping Copilot SDK init (offline backend, no creds).");
                    EnsureStubInitialized();
                }
                else
                {
                    _logger.LogInformation("Post-bind: starting Copilot SDK session...");
                    await EnsureSdkSessionAsync(bgCt);
                }

                var seed = !string.IsNullOrWhiteSpace(initialPrompt)
                    ? initialPrompt
                    : (!string.IsNullOrWhiteSpace(problemStatement) ? problemStatement : null);
                if (!string.IsNullOrWhiteSpace(seed))
                {
                    _logger.LogInformation("Post-bind: seeding session with initial context (len={Len}).", seed!.Length);
                    await SendMessageAsync("user_message", seed!, $"bind-seed-{Guid.NewGuid():n}", null, bgCt);
                }

                _logger.LogInformation("Post-bind: {Mode} session ready.", _forceStub ? "STUB" : "SDK");
            }
            catch (OperationCanceledException) { /* shutting down */ }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Post-bind SDK session start failed.");
                AppendEvent("session.error", new { message = "session start failed after bind" });
            }
        }, bgCt);
    }

    /// <summary>
    /// Routes a steered message to the SDK session.
    /// </summary>
    private async Task ProcessMessageAsync(string type, string content, string externalId, JsonElement? attachments, CancellationToken ct)
    {
        try
        {
            if (string.Equals(type, "abort", StringComparison.OrdinalIgnoreCase))
            {
                // Abort never needs attachment handling.
                if (_forceStub)
                {
                    await ProcessMessageStubAsync(type, string.Empty, externalId, ct);
                    return;
                }

                var sdkSession = await EnsureSdkSessionAsync(ct);
                await sdkSession.AbortAsync(ct);
                return;
            }

            var prepared = await PreparePromptContentAsync(content, attachments, ct);
            if (string.IsNullOrWhiteSpace(prepared.Prompt))
            {
                _logger.LogWarning("Dropped empty message after attachment validation.");
                AppendEvent("session.warning", new { message = "unsupported attachment payload dropped" });
                return;
            }

            // STUB mode: never touch the real SDK / bundled CLI. Drive the
            // deterministic offline backend instead (no Copilot/GitHub creds).
            if (_forceStub)
            {
                await ProcessMessageStubAsync(type, prepared.Prompt, externalId, ct);
                return;
            }

            var session = await EnsureSdkSessionAsync(ct);
            await session.SendAsync(new MessageOptions { Prompt = prepared.Prompt }, ct);
        }
        catch (OperationCanceledException) { /* silent */ }
        catch (Exception ex)
        {
            _logger.LogError(ex, "SDK error for externalId={ExternalId}", externalId);
            AppendEvent("session.error", new { message = ex.Message, externalId });
        }
    }

    /// <summary>
    /// Deterministic offline backend used when <c>COPILOT_FORCE_STUB</c> is set.
    /// Emits the SAME event shapes the real SDK path produces (so the shim + CLI
    /// see a normal turn): <c>assistant.turn_start</c> → <c>assistant.message</c>
    /// (acknowledging the user content) → <c>assistant.turn_end</c> →
    /// <c>session.idle</c>. No SDK, no bundled CLI, no network, no credentials.
    /// </summary>
    private async Task ProcessMessageStubAsync(string type, string content, string externalId, CancellationToken ct)
    {
        // An abort with no real turn in flight just closes the turn cleanly.
        if (string.Equals(type, "abort", StringComparison.OrdinalIgnoreCase))
        {
            AppendEvent("session.idle", new { });
            return;
        }

        EnsureStubInitialized();

        var turnId = $"stub-turn-{Guid.NewGuid():n}";
        var interactionId = string.IsNullOrEmpty(externalId) ? null : externalId;

        AppendEvent("assistant.turn_start", new { turnId, interactionId });

        // Small deterministic "think" delay so /events streams a turn over time
        // rather than all at once. Honour service-lifetime cancellation.
        try { await Task.Delay(500, ct); }
        catch (OperationCanceledException) { return; }

        AppendEvent("assistant.message", new
        {
            messageId = $"msg-{Guid.NewGuid():n}",
            content = $"I'm a stub response to: {content}",
            turnId,
        });

        AppendEvent("assistant.turn_end", new { turnId });
        AppendEvent("session.idle", new { });
    }

    private async Task<PreparedMessage> PreparePromptContentAsync(string content, JsonElement? attachments, CancellationToken ct)
    {
        var promptParts = new List<string>();
        if (!string.IsNullOrWhiteSpace(content))
        {
            promptParts.Add(content.TrimEnd());
        }

        var savedAttachments = await SaveImageAttachmentsAsync(attachments, ct);
        if (savedAttachments.Count > 0)
        {
            var note = new StringBuilder();
            note.AppendLine("Pasted image attachment(s) saved in the workspace:");
            foreach (var attachment in savedAttachments)
            {
                note.AppendLine($"- {attachment.Path}");
            }
            promptParts.Add(note.ToString().TrimEnd());

            AppendEvent("session.info", new
            {
                message = $"📎 Saved {savedAttachments.Count} image attachment(s) to workspace.",
            });
        }

        return new PreparedMessage(string.Join("\n\n", promptParts), savedAttachments);
    }

    private async Task<IReadOnlyList<StoredAttachment>> SaveImageAttachmentsAsync(JsonElement? attachments, CancellationToken ct)
    {
        var saved = new List<StoredAttachment>();
        foreach (var attachment in EnumerateAttachmentElements(attachments))
        {
            if (!TryDecodeImageAttachment(attachment, saved.Count, out var decoded, out var reason))
            {
                if (!string.IsNullOrWhiteSpace(reason))
                {
                    _logger.LogWarning("Dropped pasted attachment: {Reason}", reason);
                }
                continue;
            }

            var uploadDir = Path.Combine(WorkspaceDir, ".copilot", "uploads");
            Directory.CreateDirectory(uploadDir);

            var path = Path.Combine(uploadDir, decoded.FileName);
            await File.WriteAllBytesAsync(path, decoded.Bytes, ct);
            saved.Add(new StoredAttachment(decoded.FileName, path, decoded.MimeType));
        }

        return saved;
    }

    private static IEnumerable<JsonElement> EnumerateAttachmentElements(JsonElement? attachments)
    {
        if (!attachments.HasValue)
        {
            yield break;
        }

        var value = attachments.Value;
        if (value.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in value.EnumerateArray())
            {
                if (item.ValueKind == JsonValueKind.Object)
                {
                    yield return item;
                }
            }
        }
        else if (value.ValueKind == JsonValueKind.Object)
        {
            yield return value;
        }
    }

    private bool TryDecodeImageAttachment(JsonElement attachment, int index, out DecodedAttachment decoded, out string reason)
    {
        decoded = null!;
        reason = string.Empty;

        var mimeType = NormalizeMimeType(GetAttachmentString(attachment, "mime_type", "mimeType", "content_type", "contentType"));
        var dataUrl = GetAttachmentString(attachment, "data_url", "dataUrl");
        var base64 = GetAttachmentString(attachment, "base64", "content_base64", "contentBase64");
        var name = GetAttachmentString(attachment, "name", "file_name", "fileName", "filename");

        if (!string.IsNullOrWhiteSpace(dataUrl))
        {
            if (!dataUrl.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
            {
                reason = "attachment data_url must be an inline data: URI";
                return false;
            }

            var comma = dataUrl.IndexOf(',');
            if (comma <= 5)
            {
                reason = "attachment data_url is malformed";
                return false;
            }

            var meta = dataUrl.Substring(5, comma - 5);
            var parts = meta.Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
            if (parts.Length > 0)
            {
                mimeType = NormalizeMimeType(parts[0]);
            }

            var sawBase64 = false;
            foreach (var part in parts)
            {
                if (string.Equals(part, "base64", StringComparison.OrdinalIgnoreCase))
                {
                    sawBase64 = true;
                    break;
                }
            }

            if (!sawBase64)
            {
                reason = "attachment data_url must be base64-encoded";
                return false;
            }

            base64 = dataUrl[(comma + 1)..];
        }

        if (!IsAllowedImageMimeType(mimeType))
        {
            reason = string.IsNullOrWhiteSpace(mimeType)
                ? "attachment is missing an image mime type"
                : $"unsupported attachment mime type '{mimeType}'";
            return false;
        }

        if (string.IsNullOrWhiteSpace(base64))
        {
            reason = "attachment is missing inline image data";
            return false;
        }

        byte[] bytes;
        try
        {
            bytes = Convert.FromBase64String(base64);
        }
        catch (FormatException)
        {
            reason = "attachment image data is not valid base64";
            return false;
        }

        if (bytes.Length > MaxAttachmentBytes)
        {
            reason = $"attachment exceeds the {MaxAttachmentBytes / (1024 * 1024)} MiB limit";
            return false;
        }

        decoded = new DecodedAttachment(
            BuildAttachmentFileName(name, mimeType, index),
            mimeType,
            bytes);
        return true;
    }

    private static int CountAttachmentItems(JsonElement? attachments)
    {
        var count = 0;
        foreach (var _ in EnumerateAttachmentElements(attachments))
        {
            count++;
        }
        return count;
    }

    private static string? GetAttachmentString(JsonElement attachment, params string[] names)
    {
        if (attachment.ValueKind != JsonValueKind.Object)
        {
            return null;
        }

        var wanted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var name in names)
        {
            wanted.Add(NormalizeAttachmentKey(name));
        }

        foreach (var prop in attachment.EnumerateObject())
        {
            if (!wanted.Contains(NormalizeAttachmentKey(prop.Name)))
            {
                continue;
            }

            return prop.Value.ValueKind == JsonValueKind.String ? prop.Value.GetString() : prop.Value.ToString();
        }

        return null;
    }

    private static string NormalizeAttachmentKey(string value)
    {
        var sb = new StringBuilder(value.Length);
        foreach (var ch in value)
        {
            if (char.IsLetterOrDigit(ch))
            {
                sb.Append(char.ToLowerInvariant(ch));
            }
        }
        return sb.ToString();
    }

    private static string NormalizeMimeType(string? mimeType)
    {
        if (string.IsNullOrWhiteSpace(mimeType))
        {
            return string.Empty;
        }

        var normalized = mimeType.Trim().ToLowerInvariant();
        var semi = normalized.IndexOf(';');
        if (semi >= 0)
        {
            normalized = normalized[..semi];
        }
        return normalized.Trim();
    }

    private static bool IsAllowedImageMimeType(string mimeType)
    {
        return !string.IsNullOrWhiteSpace(mimeType) && AllowedImageMimeTypes.Contains(mimeType);
    }

    private static string BuildAttachmentFileName(string? originalName, string mimeType, int index)
    {
        var baseName = "pasted-image";
        if (!string.IsNullOrWhiteSpace(originalName))
        {
            var cleaned = Path.GetFileName(originalName.Trim());
            if (!string.IsNullOrWhiteSpace(cleaned))
            {
                var withoutExt = Path.GetFileNameWithoutExtension(cleaned);
                if (!string.IsNullOrWhiteSpace(withoutExt))
                {
                    baseName = CleanFileComponent(withoutExt);
                }
            }
        }

        var extension = MimeTypeToExtension(mimeType);
        var stamp = DateTimeOffset.UtcNow.ToString("yyyyMMdd-HHmmssfff", CultureInfo.InvariantCulture);
        return $"{baseName}-{stamp}-{index + 1}{extension}";
    }

    private static string CleanFileComponent(string value)
    {
        var invalid = Path.GetInvalidFileNameChars();
        var sb = new StringBuilder(value.Length);
        foreach (var ch in value)
        {
            sb.Append(Array.IndexOf(invalid, ch) >= 0 ? '_' : ch);
        }
        var cleaned = sb.ToString().Trim();
        return string.IsNullOrWhiteSpace(cleaned) ? "pasted-image" : cleaned;
    }

    private static string MimeTypeToExtension(string mimeType)
    {
        return mimeType.ToLowerInvariant() switch
        {
            "image/png" => ".png",
            "image/jpeg" => ".jpg",
            "image/jpg" => ".jpg",
            "image/gif" => ".gif",
            "image/webp" => ".webp",
            "image/bmp" => ".bmp",
            "image/avif" => ".avif",
            _ => ".img",
        };
    }

    /// <summary>
    /// One-time stub backend initialization: emits the same initial
    /// <c>session.usage_info</c> seed the SDK path emits, so the CLI sees a
    /// consistent session shape. Idempotent via CAS.
    /// </summary>
    private void EnsureStubInitialized()
    {
        if (Interlocked.CompareExchange(ref _stubInitialized, 1, 0) != 0)
        {
            return;
        }

        AppendEvent("session.usage_info", new
        {
            tokenLimit = 128000,
            currentTokens = 0,
            messagesLength = 0,
            isInitial = true,
        });

        _logger.LogInformation("STUB backend initialized (offline; no SDK, no CLI, no token).");
    }

    /// <summary>
    /// Lazily starts the <see cref="CopilotClient"/> (spawns the bundled CLI in
    /// server mode), creates one session, and wires the SDK event callbacks to
    /// <see cref="AppendEvent"/>. Idempotent and safe under concurrency.
    /// </summary>
    private async Task<GHSession> EnsureSdkSessionAsync(CancellationToken ct)
    {
        if (_session is not null)
        {
            return _session;
        }

        await _sdkInitLock.WaitAsync(ct);
        try
        {
            if (_session is not null)
            {
                return _session;
            }

            _logger.LogInformation("Starting Copilot SDK client (spawning bundled CLI in server mode)...");

            // Pass token and enable Mission Control (remote session) integration at
            // the client level. EnableRemoteSessions=true is required for cloud
            // sessions to register with GitHub's backend (session.create). LogLevel
            // Debug surfaces CLI stderr so failures are visible in pod logs.
            // UseLoggedInUser=false prevents the CLI reading ~/.config/gh/hosts.yml
            // (which doesn't exist in this container) and uses our injected token.
            var clientOptions = new CopilotClientOptions
            {
                GitHubToken          = string.IsNullOrEmpty(_token) ? null : _token,
                // The agent runs as root inside the kata VM and works out of the
                // writable /workspace mount (the read-only /app holds the service).
                WorkingDirectory     = WorkspaceDir,
                // false: this pod IS the session backend — it must not try to register
                // itself as a remote client with GitHub's ADC (api.githubcopilot.com).
                // true causes a 500 "failed to create agent compute" + session.warning noise.
                EnableRemoteSessions = false,
                UseLoggedInUser      = false,
                LogLevel             = CopilotLogLevel.Debug,
            };

            // The agent clones and builds under /workspace (writable emptyDir). The
            // mount provides it at runtime; create it defensively so the CLI can spawn
            // with this cwd even on an unmounted/dev run.
            try { Directory.CreateDirectory(WorkspaceDir); }
            catch (Exception ex) { _logger.LogWarning(ex, "Could not ensure workspace dir {Dir}", WorkspaceDir); }

            var client = new CopilotClient(clientOptions);
            await client.StartAsync(ct);

            var config = new SessionConfig
            {
                // Credential enters via the session config, not the process env
                // (keeps it out of /proc/<pid>/environ). Late-bound: _token is
                // populated from the /bind body, never from env/disk.
                GitHubToken = string.IsNullOrEmpty(_token) ? null : _token,
                // Agent tool execution / repo clone cwd → writable /workspace.
                WorkingDirectory = WorkspaceDir,
                OnPermissionRequest = PermissionHandler.ApproveAll,
            };

            // Wire the late-bound repository target (bind-contract §1.2). The SDK
            // models owner/name/branch on CloudSessionOptions.Repository.
            if (!string.IsNullOrEmpty(_repoOwner) && !string.IsNullOrEmpty(_repoName))
            {
                config.Cloud = new CloudSessionOptions
                {
                    Repository = new CloudSessionRepository
                    {
                        Owner = _repoOwner,
                        Name = _repoName,
                        Branch = string.IsNullOrEmpty(_branch) ? null : _branch,
                    },
                };
            }

            var session = await client.CreateSessionAsync(config, ct);

            // SDK event -> session event translation.
            session.On<AssistantTurnStartEvent>(evt =>
            {
                AppendEvent("assistant.turn_start", new
                {
                    turnId = evt.Data?.TurnId,
                    interactionId = evt.Data?.InteractionId,
                });
            });

            session.On<AssistantIntentEvent>(evt =>
            {
                AppendEvent("assistant.intent", new
                {
                    intent = evt.Data?.Intent ?? "Generating response…",
                }, ephemeral: true);
            });

            session.On<AssistantMessageDeltaEvent>(evt =>
            {
                AppendEvent("assistant.message_delta", new
                {
                    messageId = evt.Data?.MessageId,
                    deltaContent = evt.Data?.DeltaContent,
                }, ephemeral: true);
            });

            session.On<AssistantMessageEvent>(evt =>
            {
                AppendEvent("assistant.message", new
                {
                    messageId = string.IsNullOrEmpty(evt.Data?.MessageId)
                        ? $"msg-{Guid.NewGuid():n}"
                        : evt.Data!.MessageId,
                    content = evt.Data?.Content ?? string.Empty,
                    turnId = evt.Data?.TurnId,
                });
            });

            session.On<AssistantTurnEndEvent>(evt =>
            {
                AppendEvent("assistant.turn_end", new
                {
                    turnId = evt.Data?.TurnId,
                });
            });

            session.On<AssistantUsageEvent>(evt =>
            {
                AppendEvent("assistant.usage", new
                {
                    model = evt.Data?.Model ?? "unknown",
                    inputTokens = evt.Data?.InputTokens ?? 0,
                    outputTokens = evt.Data?.OutputTokens ?? 0,
                });
            });

            session.On<SessionIdleEvent>(_ =>
            {
                AppendEvent("session.idle", new { });
            });

            session.On<SessionErrorEvent>(evt =>
            {
                // Never echo the token; surface only the SDK-reported error shape.
                AppendEvent("session.error", new
                {
                    message = evt.Data?.Message ?? "Copilot session error.",
                    errorType = evt.Data?.ErrorType,
                    statusCode = evt.Data?.StatusCode,
                });
            });

            // P1: Tool execution lifecycle.
            session.On<ToolExecutionStartEvent>(evt =>
            {
                // report_intent is a backend/model tool the SDK surfaces as an ordinary
                // tool call; the cloud model uses it to report what it's about to do.
                // Translate it into the clean muted activity line (assistant.intent,
                // ephemeral) instead of a tool row, and remember its toolCallId so the
                // matching tool.execution_complete is suppressed too. The SDK still
                // executes the tool internally — only the client event stream is filtered.
                var startToolName = evt.Data?.ToolName;
                if (startToolName == "report_intent" || startToolName == "reportIntent")
                {
                    var intentToolCallId = evt.Data?.ToolCallId;
                    if (!string.IsNullOrEmpty(intentToolCallId))
                    {
                        _intentToolCallIds[intentToolCallId!] = 0;
                    }
                    AppendEvent("assistant.intent", new
                    {
                        intent = ExtractIntentText(evt.Data?.Arguments),
                    }, ephemeral: true);
                    return;
                }

                // The CLI TUI builds tool rows only from assistant.message
                // data.toolRequests (keyed by toolCallId); tool.execution_start and
                // tool.execution_complete merely decorate that pre-existing row. Emit
                // a toolRequests-bearing assistant.message FIRST — with the SAME
                // toolCallId — so the row exists before the decorators run. Content is
                // empty: this message exists to register the tool-call request, mirroring
                // the CLI local agent loop (assistant.message(toolRequests) precedes
                // tool.execution_start). The final assistant text arrives later via the
                // separate AssistantMessageEvent and is unaffected.
                AppendEvent("assistant.message", new
                {
                    messageId = $"msg-{Guid.NewGuid():n}",
                    content = string.Empty,
                    turnId = evt.Data?.TurnId,
                    toolRequests = new[]
                    {
                        new ToolRequest(
                            ToolCallId: evt.Data?.ToolCallId,
                            Name: evt.Data?.ToolName,
                            Arguments: evt.Data?.Arguments),
                    },
                });

                AppendEvent("tool.execution_start", new
                {
                    toolCallId = evt.Data?.ToolCallId,
                    turnId = evt.Data?.TurnId,
                    toolName = evt.Data?.ToolName,
                    mcpServerName = evt.Data?.McpServerName,
                    arguments = evt.Data?.Arguments,
                    displayVerbatim = evt.Data?.DisplayVerbatim,
                });
            });

            session.On<ToolExecutionCompleteEvent>(evt =>
            {
                // Suppress the completion for a report_intent call (already surfaced as
                // an assistant.intent line in the start handler). ToolExecutionCompleteData
                // carries no ToolName, so match on ToolDescription.Name when present and
                // fall back to the toolCallId set populated at start time. Removing the id
                // keeps the set from leaking. SDK-side execution is unaffected.
                var completeToolCallId = evt.Data?.ToolCallId;
                var completeToolName = evt.Data?.ToolDescription?.Name;
                var wasIntentCall = !string.IsNullOrEmpty(completeToolCallId)
                    && _intentToolCallIds.TryRemove(completeToolCallId!, out _);
                if (wasIntentCall
                    || completeToolName == "report_intent"
                    || completeToolName == "reportIntent")
                {
                    return;
                }

                // result shape: content = concise LLM string (may be truncated);
                // detailedContent = full output for UI/timeline display; the CLI TUI
                // reads detailedContent first and falls back to content.
                AppendEvent("tool.execution_complete", new
                {
                    toolCallId = evt.Data?.ToolCallId,
                    turnId = evt.Data?.TurnId,
                    success = evt.Data?.Success ?? true,
                    result = evt.Data?.Result is null ? null : new
                    {
                        content = evt.Data.Result.Content,
                        detailedContent = evt.Data.Result.DetailedContent,
                    },
                });
            });

            // P1: Session info and warning messages.
            session.On<SessionInfoEvent>(evt =>
            {
                AppendEvent("session.info", new
                {
                    message = evt.Data?.Message,
                    infoType = evt.Data?.InfoType,
                });
            });

            session.On<SessionWarningEvent>(evt =>
            {
                AppendEvent("session.warning", new
                {
                    message = evt.Data?.Message,
                    warningType = evt.Data?.WarningType,
                });
            });

            // P2: Session title set by the SDK after the first assistant turn.
            session.On<SessionTitleChangedEvent>(evt =>
            {
                AppendEvent("session.title_changed", new
                {
                    title = evt.Data?.Title,
                });
            });

            // P2: SDK-initiated session shutdown (e.g. context overflow, idle timeout).
            session.On<SessionShutdownEvent>(evt =>
            {
                AppendEvent("session.shutdown", new
                {
                    reason = evt.Data?.ShutdownType.Value ?? "sdk_shutdown",
                    errorReason = evt.Data?.ErrorReason,
                });
            });

            // P2: Streaming progress — total bytes accumulated across all deltas.
            session.On<AssistantStreamingDeltaEvent>(evt =>
            {
                AppendEvent("assistant.streaming_delta", new
                {
                    totalResponseSizeBytes = evt.Data?.TotalResponseSizeBytes ?? 0L,
                }, ephemeral: true);
            });

            // P2: Partial tool output streamed before the tool completes.
            session.On<ToolExecutionPartialResultEvent>(evt =>
            {
                AppendEvent("tool.execution_partial_result", new
                {
                    toolCallId = evt.Data?.ToolCallId,
                    partialOutput = evt.Data?.PartialOutput,
                }, ephemeral: true);
            });

            // P3: Subagent lifecycle (e.g. Claude spawning a sub-model).
            session.On<SubagentStartedEvent>(evt =>
            {
                AppendEvent("subagent.started", new
                {
                    agentName = evt.Data?.AgentName,
                    agentDisplayName = evt.Data?.AgentDisplayName,
                    toolCallId = evt.Data?.ToolCallId,
                });
            });

            session.On<SubagentCompletedEvent>(evt =>
            {
                AppendEvent("subagent.completed", new
                {
                    agentName = evt.Data?.AgentName,
                    agentDisplayName = evt.Data?.AgentDisplayName,
                    toolCallId = evt.Data?.ToolCallId,
                    totalTokens = evt.Data?.TotalTokens,
                });
            });

            // P3: Mode switch (e.g. agent → plan → normal).
            session.On<SessionModeChangedEvent>(evt =>
            {
                AppendEvent("session.mode_changed", new
                {
                    newMode = evt.Data?.NewMode.Value,
                    previousMode = evt.Data?.PreviousMode.Value,
                });
            });

            // P3: SDK resume event (fired when the CLI reconnects to a running session).
            session.On<SessionResumeEvent>(evt =>
            {
                AppendEvent("session.resume", new
                {
                    resumeTime = evt.Data?.ResumeTime.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", System.Globalization.CultureInfo.InvariantCulture),
                    eventCount = evt.Data?.EventCount ?? 0L,
                });
            });

            _client = client;
            _session = session;

            AppendEvent("session.usage_info", new
            {
                tokenLimit = 128000,
                currentTokens = 0,
                messagesLength = 0,
                isInitial = true,
            });

            _logger.LogInformation("Copilot SDK session created and event callbacks registered.");
            return session;
        }
        finally
        {
            _sdkInitLock.Release();
        }
    }

    /// <summary>
    /// Called by the <c>GET /events</c> handler. Returns every event whose
    /// timestamp is strictly greater than <paramref name="since"/> (or all
    /// events when <paramref name="since"/> is null), in chronological order.
    /// </summary>
    public IReadOnlyList<SessionEvent> GetEventsSince(DateTimeOffset? since)
    {
        lock (_lock)
        {
            if (since is null)
            {
                return _events.ToList();
            }

            var sinceUtc = since.Value.ToUniversalTime();
            return _events
                .Where(e => ParseTimestamp(e.Timestamp) > sinceUtc)
                .ToList();
        }
    }

    /// <summary>
    /// Internal helper: appends an event with a unique id, a strictly-increasing
    /// ISO-8601 UTC timestamp, and <c>parentId</c> chained to the previous event.
    /// </summary>
    private SessionEvent AppendEvent(string type, object data, bool ephemeral = false)
    {
        lock (_lock)
        {
            var now = DateTimeOffset.UtcNow;
            if (now <= _lastTimestamp)
            {
                // Ensure strict monotonicity even for events created in the same tick.
                now = _lastTimestamp.AddMilliseconds(1);
            }
            _lastTimestamp = now;

            var evt = new SessionEvent(
                Id: $"evt-{Guid.NewGuid():n}",
                Timestamp: now.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture),
                ParentId: _lastEventId,
                Type: type,
                Data: data,
                Ephemeral: ephemeral ? true : (bool?)null);

            _lastEventId = evt.Id;
            _events.Add(evt);

            _logger.LogInformation("Event appended: type={Type} id={Id} ts={Ts}", evt.Type, evt.Id, evt.Timestamp);
            return evt;
        }
    }

    private static DateTimeOffset ParseTimestamp(string ts) =>
        DateTimeOffset.Parse(ts, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal);

    // Pull the `intent` string out of a report_intent tool call's arguments.
    // Arguments is whatever the SDK surfaces (a JsonElement) — usually an object with
    // an `intent` property, occasionally a JSON string that itself encodes that object.
    // Defensive on every path: returns a sensible default and never throws, so a
    // malformed argument can't break the event stream.
    private static string ExtractIntentText(JsonElement? arguments)
    {
        const string fallback = "Working…";
        if (arguments is not JsonElement el)
        {
            return fallback;
        }
        try
        {
            if (el.ValueKind == JsonValueKind.Object)
            {
                return ReadIntentProperty(el, fallback);
            }
            if (el.ValueKind == JsonValueKind.String)
            {
                var raw = el.GetString();
                if (string.IsNullOrWhiteSpace(raw))
                {
                    return fallback;
                }
                try
                {
                    using var doc = JsonDocument.Parse(raw!);
                    return ReadIntentProperty(doc.RootElement, raw!);
                }
                catch (JsonException)
                {
                    // The argument was a plain string, not encoded JSON — use it as-is.
                    return raw!;
                }
            }
        }
        catch
        {
            // Never let intent extraction abort the handler.
        }
        return fallback;
    }

    private static string ReadIntentProperty(JsonElement obj, string fallback)
    {
        if (obj.ValueKind == JsonValueKind.Object
            && obj.TryGetProperty("intent", out var intentEl)
            && intentEl.ValueKind == JsonValueKind.String)
        {
            var text = intentEl.GetString();
            return string.IsNullOrWhiteSpace(text) ? fallback : text!;
        }
        return fallback;
    }

    /// <summary>Tears down the SDK session and client (spawned CLI process).</summary>
    public async ValueTask DisposeAsync()
    {
        try
        {
            _serviceCts.Cancel();
        }
        catch { /* already disposed */ }

        // Notify consumers that the pod is going away before the SDK tears down.
        try
        {
            AppendEvent("session.shutdown", new { reason = "pod_terminating" });
        }
        catch { /* best-effort */ }

        try
        {
            if (_session is not null)
            {
                await _session.DisposeAsync();
            }
            if (_client is not null)
            {
                await _client.DisposeAsync();
            }
        }
        catch (Exception ex)
        {
            _logger.LogWarning(ex, "Error disposing Copilot SDK session/client.");
        }
        finally
        {
            // Scrub in-memory secrets (defense-in-depth; pod deletion is the
            // primary scrub per bind-contract §3.1). Strings are immutable so we
            // drop the references; the bind token bytes were already zeroed.
            _token = null;
            ScrubBindToken();

            _sdkInitLock.Dispose();
            _serviceCts.Dispose();
        }

        GC.SuppressFinalize(this);
    }
}

/// <summary>
/// Result of a <c>POST /bind</c> attempt: the HTTP status code and the opaque
/// JSON body to emit (bind-contract §1.3–§1.4). Auth failures carry no detail to
/// avoid an oracle.
/// </summary>
public record BindOutcome(int StatusCode, object Body)
{
    public static BindOutcome Ok(string sessionId) =>
        new(200, new { status = "bound", session_id = sessionId, session_active = true });

    public static BindOutcome Bad(string error) =>
        new(400, new { error });

    public static BindOutcome Unauthorized() =>
        new(401, new { error = "invalid bind token" });

    public static BindOutcome Unavailable() =>
        new(503, new { error = "bind not ready", status = "not_ready" });

    public static BindOutcome Conflict(string? sessionId) =>
        new(409, new { error = "already bound", session_id = sessionId });

    public static BindOutcome Gone(string? sessionId) =>
        new(410, new { error = "bind token already used", session_id = sessionId });

    public static BindOutcome Unprocessable() =>
        new(422, new { error = "github_token rejected" });
}
