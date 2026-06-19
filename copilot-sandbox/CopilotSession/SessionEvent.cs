namespace CopilotSession;

/// <summary>
/// A single session event in the shape the outer Copilot CLI consumes
/// (per Rusty's <c>events-endpoint-analysis.md</c>). The shim polls
/// <c>GET /events</c>, maps these one-to-one into the per-session events array
/// served at <c>GET /agents/tasks/{id}/events</c>, and the CLI replays them.
///
/// Required fields for the CLI: <see cref="Id"/>, <see cref="Timestamp"/>
/// (sortable ISO-8601 string), <see cref="Type"/>. <see cref="ParentId"/> and
/// <see cref="Data"/> are recommended and present on every event we produce.
/// </summary>
public record SessionEvent(
    string Id,
    string Timestamp,
    string? ParentId,
    string Type,
    object Data,
    [property: System.Text.Json.Serialization.JsonPropertyName("ephemeral")]
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    bool? Ephemeral = null
);

/// <summary>
/// One tool-call request carried on <c>assistant.message</c> data via the
/// <c>toolRequests[]</c> array. The CLI TUI's timeline reducer builds a
/// <c>tool_call_requested</c> row keyed by <see cref="ToolCallId"/> from each
/// entry; the standalone <c>tool.execution_start</c>/<c>tool.execution_complete</c>
/// events only decorate that pre-existing row by matching <see cref="ToolCallId"/>.
/// An <c>assistant.message</c> carrying these MUST be emitted BEFORE those
/// lifecycle events or the decorators find no row and silently no-op (which is
/// why pod-emitted tool events did not render).
///
/// Field names are the camelCase the CLI schema expects. <see cref="ToolTitle"/>
/// is optional and omitted when null (the SDK does not surface a display title).
/// </summary>
public record ToolRequest(
    [property: System.Text.Json.Serialization.JsonPropertyName("toolCallId")]
    string? ToolCallId,
    [property: System.Text.Json.Serialization.JsonPropertyName("name")]
    string? Name,
    [property: System.Text.Json.Serialization.JsonPropertyName("arguments")]
    object? Arguments,
    [property: System.Text.Json.Serialization.JsonPropertyName("toolTitle")]
    [property: System.Text.Json.Serialization.JsonIgnore(Condition = System.Text.Json.Serialization.JsonIgnoreCondition.WhenWritingNull)]
    string? ToolTitle = null
);
