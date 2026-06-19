// ========================================
// Wizard Base — Shared wizard infrastructure
// State, open/close, navigation, tabs, footer
//
// Product-specific wizard dispatch (wizardCreate,
// renderWizardStep, _wizardMaxSteps) lives in js/app.js
// via the registerWizard() registry.
// ========================================

// ---- Wizard State ----
let wizardMode = ''; // 'deploy' | 'create-manager'
let wizardStep = 1;
let wizardState = {};
let wizardErrors = {};

// ---- Open/Close ----

function showWizardOverlay() {
    const overlay = document.getElementById('wizardOverlay');
    if (overlay) {
        overlay.style.display = 'flex';
        showAzureLoader();
        setTimeout(() => { hideAzureLoader(); }, 400);
    }
    // Update URL to reflect wizard open
    if (!_isPopState) {
        const newHash = _stateToHash();
        if (window.location.hash !== newHash) {
            history.pushState(null, '', newHash);
        }
    }
}

function closeWizard() {
    const overlay = document.getElementById('wizardOverlay');
    if (overlay) overlay.style.display = 'none';
    wizardMode = '';
    wizardStep = 1;
    wizardState = {};
    // Restore URL to the underlying view
    if (!_isPopState) {
        const newHash = _stateToHash();
        if (window.location.hash !== newHash) {
            history.pushState(null, '', newHash);
        }
    }
}

// ---- Wizard Navigation ----
// _wizardMaxSteps(), wizardCreate(), renderWizardStep() are provided
// by js/app.js via the registerWizard() registry.

function wizardNext() {
    const maxSteps = _wizardMaxSteps();
    if (wizardStep < maxSteps) {
        wizardStep++;
        renderWizardStep();
    }
}

function wizardPrev() {
    if (wizardStep > 1) {
        wizardStep--;
        renderWizardStep();
    }
}

// ---- Helper: Wizard Tab Bar ----

function renderWizardTabs(steps, currentStep) {
    var tabs = steps.map((s, i) => {
        const stepNum = i + 1;
        let cls = 'wizard-step-tab';
        if (stepNum === currentStep) { cls += ' step-active'; }
        else if (stepNum < currentStep) { cls += ' step-done'; }
        return `<div class="${cls}" onclick="wizardStep=${stepNum}; renderWizardStep()" style="cursor:pointer">${stepNum}. ${s}</div>`;
    }).join('');
    return `<div class="wizard-steps">${tabs}</div>`;
}

// ---- Helper: Wizard Footer ----

function renderWizardFooter(steps, currentStep, mode) {
    const totalSteps = steps.length;
    const nextLabel = currentStep < totalSteps ? `Next : ${steps[currentStep]} >` : '';
    return `
        <div class="wizard-footer">
            <button class="btn-review-create" onclick="${currentStep === totalSteps ? (mode === 'deploy' ? 'wizardCreate()' : 'wizardCreate()') : `wizardStep=${totalSteps}; renderWizardStep()`}">
                ${currentStep === totalSteps ? 'Create' : 'Review + create'}
            </button>
            ${currentStep > 1 ? `<button class="btn-next" onclick="wizardPrev()">< Previous</button>` : ''}
            ${currentStep < totalSteps ? `<button class="btn-next" onclick="wizardNext()">${nextLabel}</button>` : ''}
        </div>
    `;
}
