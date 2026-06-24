using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;
using CopilotSession;

var builder = WebApplication.CreateBuilder(args);

// Structured console logging from day one.
builder.Logging.ClearProviders();
builder.Logging.AddSimpleConsole(options =>
{
    options.SingleLine = true;
    options.TimestampFormat = "HH:mm:ss.fff ";
});

builder.Services.AddSingleton<CopilotSessionService>();

var app = builder.Build();
var logger = app.Services.GetRequiredService<ILogger<Program>>();

// --------------------------------------------------------------------------
// Late binding: the pod starts env-less and WITHOUT a credential. It does NOT
// initialize the Copilot SDK at startup — the GitHub token + repo arrive later
// via POST /bind (agent-sandbox hard-rejects spec.env on a warm pool). The SDK
// session is started lazily after a successful bind. Token resolution + bind
// enforcement live in CopilotSessionService; no secret is ever logged.
// --------------------------------------------------------------------------

// --------------------------------------------------------------------------
// POST /bind — shim late-binds the GitHub token + repo to this warm pod.
// Bind token rides Authorization: Bearer (NOT the body); the pod authenticates
// it by SHA-256-hashing it and comparing base64(SHA-256(T)) to the hash projected
// via the Downward API (docs/k8s/bind-delivery.md). Single-use; the pod is bound
// exactly once and never re-bound. Returns 503 while the hash annotation has not
// propagated yet (kubelet refresh lag) so the shim retries. See bind-contract.md.
// Body: { session_id, task_id, claim_name, github_token, repository{owner,name},
//         branch?, problem_statement?, initial_prompt?, skills?, mcp_servers? }
// --------------------------------------------------------------------------
app.MapPost("/bind", (BindRequest req, HttpRequest http, CopilotSessionService session) =>
{
    if (req is null)
    {
        return Results.BadRequest(new { error = "missing body" });
    }

    // Extract the bind token from Authorization: Bearer <token>. Never logged.
    string? bindToken = null;
    var auth = http.Headers.Authorization.ToString();
    if (!string.IsNullOrWhiteSpace(auth))
    {
        const string prefix = "Bearer ";
        bindToken = auth.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            ? auth[prefix.Length..].Trim()
            : auth.Trim();
    }

    var outcome = session.Bind(
        bindToken,
        req.SessionId,
        req.TaskId,
        req.ClaimName,
        req.GithubToken,
        req.Repository?.Owner,
        req.Repository?.Name,
        req.Branch,
        req.ProblemStatement,
        req.InitialPrompt,
        req.Skills,
        req.McpServers);

    return Results.Json(outcome.Body, statusCode: outcome.StatusCode);
});

// --------------------------------------------------------------------------
// POST /message — shim forwards a steered user message. Processing is async;
// we accept and return 202 immediately. Pre-bind the pod has no credential, so
// it returns 409 Conflict (not bound).
// Body: { type: "user_message", content: "...", external_id: "...",
//         attachments?: [ { mime_type, data_url|base64, name? } ] }
// --------------------------------------------------------------------------
app.MapPost("/message", async (MessageRequest req, CopilotSessionService session, CancellationToken ct) =>
{
    if (!session.IsBound)
    {
        return Results.Json(new { error = "not bound" }, statusCode: StatusCodes.Status409Conflict);
    }

    var hasContent = !string.IsNullOrWhiteSpace(req?.Content);
    var hasAttachments = req?.Attachments.HasValue == true &&
        req.Attachments.Value.ValueKind is JsonValueKind.Array or JsonValueKind.Object;

    if (req is null || (!hasContent && !hasAttachments))
    {
        return Results.BadRequest(new { error = "missing 'content' or 'attachments'" });
    }

    var type = string.IsNullOrEmpty(req.Type) ? "user_message" : req.Type;
    var externalId = req.ExternalId ?? string.Empty;

    await session.SendMessageAsync(type, req.Content ?? string.Empty, externalId, req.Attachments, ct);
    return Results.Accepted(value: new { status = "accepted" });
});

// --------------------------------------------------------------------------
// GET /events?since=<ISO-timestamp> — shim polls for new events. Pre-bind there
// is no session yet, so it returns 425 Too Early (not bound) to tell the poller
// to back off and retry.
// Returns { events: [...], total: N }.
// --------------------------------------------------------------------------
app.MapGet("/events", (string? since, CopilotSessionService session) =>
{
    if (!session.IsBound)
    {
        return Results.Json(new { error = "not bound" }, statusCode: 425);
    }

    DateTimeOffset? sinceTs = null;
    if (!string.IsNullOrWhiteSpace(since))
    {
        if (DateTimeOffset.TryParse(since, CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out var parsed))
        {
            sinceTs = parsed;
        }
        else
        {
            return Results.BadRequest(new { error = $"invalid 'since' timestamp: {since}" });
        }
    }

    var events = session.GetEventsSince(sinceTs);
    return Results.Ok(new { events, total = events.Count });
});

// --------------------------------------------------------------------------
// GET /health — { status: "ok", sessionActive: bool, bound: bool }
// Always 200 while the HTTP server is up so warm-pool readiness probes pass
// even before the pod is bound (warm-pool requirement, bind-contract §5.1.2).
// --------------------------------------------------------------------------
app.MapGet("/health", (CopilotSessionService session) =>
    Results.Ok(new { status = "ok", sessionActive = session.SessionActive, bound = session.IsBound }));

logger.LogInformation("CopilotSession starting UNBOUND. Endpoints: POST /bind, POST /message, GET /events, GET /health");

app.Run();

namespace CopilotSession
{
    /// <summary>
    /// Body of <c>POST /message</c> sent by the shim. The shim uses snake_case
    /// (<c>external_id</c>), so the property is mapped explicitly.
    /// </summary>
    public record MessageRequest(
        [property: System.Text.Json.Serialization.JsonPropertyName("type")] string? Type,
        [property: System.Text.Json.Serialization.JsonPropertyName("content")] string? Content,
        [property: System.Text.Json.Serialization.JsonPropertyName("external_id")] string? ExternalId,
        [property: System.Text.Json.Serialization.JsonPropertyName("attachments")] JsonElement? Attachments);

    /// <summary>
    /// Body of <c>POST /bind</c> (bind-contract §1.2). The bind token is NOT here —
    /// it rides the <c>Authorization: Bearer</c> header. <c>github_token</c> is the
    /// only secret in the body and is never logged.
    /// </summary>
    public record BindRequest(
        [property: JsonPropertyName("session_id")] string? SessionId,
        [property: JsonPropertyName("task_id")] string? TaskId,
        [property: JsonPropertyName("claim_name")] string? ClaimName,
        [property: JsonPropertyName("github_token")] string? GithubToken,
        [property: JsonPropertyName("repository")] BindRepository? Repository,
        [property: JsonPropertyName("branch")] string? Branch,
        [property: JsonPropertyName("problem_statement")] string? ProblemStatement,
        [property: JsonPropertyName("initial_prompt")] string? InitialPrompt,
        [property: JsonPropertyName("skills")] JsonElement? Skills,
        [property: JsonPropertyName("mcp_servers")] JsonElement? McpServers);

    /// <summary>Repository target inside the <see cref="BindRequest"/>.</summary>
    public record BindRepository(
        [property: JsonPropertyName("owner")] string? Owner,
        [property: JsonPropertyName("name")] string? Name);
}
