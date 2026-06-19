// ========================================
// Sample Data — GitHub Copilot Kubernetes Sandbox Manager
// ========================================

const SAMPLE_DATA = {
    sessions: [
        { id: 'task-001', sessionId: 'sess-abc123', status: 'active', owner: 'sabbour', ownerLogin: 'sabbour', repo: 'sabbour/my-app', createdAt: new Date(Date.now() - 120000).toISOString(), eventCount: 8, steerCount: 2, sandboxId: 'sandboxclaim-abc123' },
        { id: 'task-002', sessionId: 'sess-def456', status: 'terminated', owner: 'sabbour', ownerLogin: 'sabbour', repo: 'sabbour/other-repo', createdAt: new Date(Date.now() - 600000).toISOString(), eventCount: 24, steerCount: 7, sandboxId: null },
    ],
    allowlist: ['12345678'],
    auditLog: [
        { ts: new Date().toISOString(), event: 'auth_ok', userId: '12345678', login: 'sabbour', taskId: 'task-001' },
        { ts: new Date(Date.now() - 30000).toISOString(), event: 'auth_denied', userId: '99999999', login: 'unknown-user', taskId: null },
    ],
    pool: { active: 1, terminated: 1 },
    warmPods: [
        { name: 'copilot-session-q5ct6', image: 'copilot-session:aks8', status: 'Running', age: '5m' },
        { name: 'copilot-session-x1234', image: 'copilot-session:aks8', status: 'Running', age: '3m' },
    ]
};
SAMPLE_DATA.resources = SAMPLE_DATA.sessions;

window.FEEDBACK_CONFIG = { repo: 'sabbour/hosted-copilot-sandbox', labels: ['prototype-feedback'], title: 'Copilot Sandbox Manager' };
