using GitHub.Copilot;

// ---------------------------------------------------------------------------
// sdk-shim-spike: Connect the GitHub Copilot SDK directly to our shim
//
// Usage:
//   COPILOT_MC_BASE_URL=http://localhost:7777 dotnet run
//
// What this proves: whether the SDK-spawned CLI will connect to our shim when
// COPILOT_MC_BASE_URL is set, and what events flow back (vs. the `copilot --cloud`
// terminal path we've been using).
//
// Approach A (default): inject COPILOT_MC_BASE_URL via CopilotClientOptions.Environment
//   — the SDK passes it to the spawned CLI process, which should cause the CLI
//     to use our shim as the compute backend.
//
// Approach B: Use SessionConfig.Cloud with a repository
//   — explicitly requests cloud compute, same as `copilot --cloud`
// ---------------------------------------------------------------------------

var shimUrl = Environment.GetEnvironmentVariable("COPILOT_MC_BASE_URL")
    ?? "http://localhost:7777";

Console.WriteLine($"=== sdk-shim-spike ===");
Console.WriteLine($"Shim URL: {shimUrl}");
Console.WriteLine($"Approach: injecting COPILOT_MC_BASE_URL into spawned CLI environment");
Console.WriteLine();

using var cts = new CancellationTokenSource();
Console.CancelKeyPress += (_, e) => { e.Cancel = true; cts.Cancel(); };

// -----------------------------------------------------------------------
// 1. Ensure COPILOT_MC_BASE_URL is set on the current process so the SDK-
//    spawned CLI inherits it (child processes inherit parent env vars).
// -----------------------------------------------------------------------
Environment.SetEnvironmentVariable("COPILOT_MC_BASE_URL", shimUrl);
Console.WriteLine($"[sdk] COPILOT_MC_BASE_URL set to: {shimUrl}");

// Use a bare CopilotClient — same as the pod service which works fine.
// EnableRemoteSessions / CopilotClientOptions.Environment caused the CLI
// to crash on startup (pipe closed before JSON-RPC handshake).
Console.WriteLine("[sdk] Creating CopilotClient...");
var client = new CopilotClient();
await client.StartAsync(cts.Token);
Console.WriteLine("[sdk] Client started.");

// -----------------------------------------------------------------------
// 2. Create a session. Try cloud mode (SessionConfig.Cloud) which mirrors
//    what `copilot --cloud` does.
// -----------------------------------------------------------------------
var sessionConfig = new SessionConfig
{
    OnPermissionRequest = PermissionHandler.ApproveAll,

    // Approach B: request cloud compute explicitly.
    // Comment this block out to test Approach A (env var only, no Cloud config).
    Cloud = new CloudSessionOptions
    {
        Repository = new CloudSessionRepository
        {
            Owner = "sabbour",
            Name  = "hosted-copilot-sandbox",
        },
    },
};

Console.WriteLine("[sdk] Creating session (Cloud mode)...");
CopilotSession session;
try
{
    session = await client.CreateSessionAsync(sessionConfig, cts.Token);
}
catch (Exception ex)
{
    Console.WriteLine($"[sdk] Session creation failed: {ex.Message}");
    Console.WriteLine($"[sdk] Retrying without Cloud config (local session + env var)...");
    sessionConfig.Cloud = null!;
    session = await client.CreateSessionAsync(sessionConfig, cts.Token);
}
Console.WriteLine("[sdk] Session created.");
Console.WriteLine();

// -----------------------------------------------------------------------
// 3. Wire up ALL event types so we can observe exactly what the SDK emits.
// -----------------------------------------------------------------------
int eventCount = 0;

void Log(string type, string detail)
{
    eventCount++;
    var ts = DateTime.Now.ToString("HH:mm:ss.fff");
    Console.WriteLine($"[{ts}] EVENT #{eventCount:D3} {type}: {detail}");
}

session.On<AssistantTurnStartEvent>(e    => Log("assistant.turn_start",     $"turnId={e.Data?.TurnId}"));
session.On<AssistantIntentEvent>(e       => Log("assistant.intent",          $"{e.Data?.Intent}"));
session.On<AssistantMessageDeltaEvent>(e => Log("assistant.message_delta",   $"msgId={e.Data?.MessageId} chunk={e.Data?.DeltaContent?.Length ?? 0}ch"));
session.On<AssistantMessageEvent>(e      => Log("assistant.message",         $"msgId={e.Data?.MessageId} len={e.Data?.Content?.Length ?? 0}ch\n  >>> {Truncate(e.Data?.Content, 120)}"));
session.On<AssistantTurnEndEvent>(e      => Log("assistant.turn_end",        $"turnId={e.Data?.TurnId}"));
session.On<AssistantUsageEvent>(e        => Log("assistant.usage",           $"model={e.Data?.Model} in={e.Data?.InputTokens} out={e.Data?.OutputTokens}"));
session.On<SessionIdleEvent>(_           => Log("session.idle",              "(session ready)"));
session.On<SessionErrorEvent>(e          => Log("session.error",             $"[{e.Data?.ErrorType}] {e.Data?.Message} (HTTP {e.Data?.StatusCode})"));
session.On<SessionInfoEvent>(e           => Log("session.info",              $"{e.Data?.Message}"));
session.On<SessionWarningEvent>(e        => Log("session.warning",           $"{e.Data?.Message}"));
session.On<SessionTitleChangedEvent>(e   => Log("session.title_changed",     $"{e.Data?.Title}"));
session.On<SessionShutdownEvent>(_       => Log("session.shutdown",          "(session ended)"));
session.On<SessionModeChangedEvent>(e    => Log("session.mode_changed",      $"{e.Data?.NewMode}"));
session.On<SessionResumeEvent>(_         => Log("session.resume",            ""));
session.On<ToolExecutionStartEvent>(e    => Log("tool.execution_start",      $"{e.Data?.ToolName} callId={e.Data?.ToolCallId}"));
session.On<ToolExecutionCompleteEvent>(e => Log("tool.execution_complete",   $"callId={e.Data?.ToolCallId} success={e.Data?.Success}"));
session.On<ToolExecutionPartialResultEvent>(e => Log("tool.execution_partial", $"callId={e.Data?.ToolCallId} len={e.Data?.PartialOutput?.Length ?? 0}"));
session.On<SubagentStartedEvent>(e       => Log("subagent.started",          $"agent={e.Data?.AgentName}"));
session.On<SubagentCompletedEvent>(e     => Log("subagent.completed",        $"agent={e.Data?.AgentName}"));

Console.WriteLine("Session ready. Type a message and press Enter. Ctrl+C to quit.");
Console.WriteLine(new string('-', 60));
Console.WriteLine();

// -----------------------------------------------------------------------
// 4. REPL loop: read from stdin, send to session, observe events.
// -----------------------------------------------------------------------
while (!cts.Token.IsCancellationRequested)
{
    Console.Write("You> ");
    var line = await ReadLineAsync(cts.Token);
    if (line is null) break;
    if (string.IsNullOrWhiteSpace(line)) continue;

    Console.WriteLine();
    Console.WriteLine("[sdk] Sending message...");
    try
    {
        await session.SendAsync(new MessageOptions { Prompt = line }, cts.Token);
    }
    catch (OperationCanceledException) { break; }
    catch (Exception ex)
    {
        Console.WriteLine($"[sdk] Send failed: {ex.Message}");
    }
    Console.WriteLine();
}

Console.WriteLine("\n[sdk] Shutting down.");
await client.DisposeAsync();

static string Truncate(string? s, int max) =>
    s is null ? "(null)" : s.Length <= max ? s : s[..max] + "…";

static async Task<string?> ReadLineAsync(CancellationToken ct)
{
    try
    {
        return await Task.Run(() => Console.ReadLine(), ct);
    }
    catch (OperationCanceledException)
    {
        return null;
    }
}

