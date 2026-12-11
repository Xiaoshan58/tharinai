// Pure, browser-safe core for the THARIN AI agent workspace.
// It never executes anything. It only validates plans, tracks verified task
// results, and computes progress from evidence supplied by a real tool runner.

export const AGENT_PLAN_FENCE = 'agent-plan';

export const TASK_STATUS = Object.freeze({
  PENDING: 'pending',
  RUNNING: 'running',
  COMPLETED: 'completed',
  FAILED: 'failed',
  BLOCKED: 'blocked',
  SKIPPED: 'skipped',
});

const DEFAULT_TOOLS = Object.freeze([
  { id: 'chat', label: 'Grounded chat', connected: true, approval: false, description: 'Ask the connected Worker a focused question with always-on web evidence.' },
  { id: 'webSearch', label: 'Web research', connected: true, approval: false, description: 'Research a question through the Worker search pipeline.' },
  { id: 'readDocument', label: 'Read uploaded document', connected: true, approval: false, description: 'Read text from a document already stored in this browser.' },
  { id: 'previewCode', label: 'Preview generated code', connected: true, approval: false, description: 'Open the existing sandboxed desktop preview for generated HTML/React files.' },
  { id: 'exportBackup', label: 'Export local backup', connected: true, approval: false, description: 'Download the existing IndexedDB backup.' },
  { id: 'readFile', label: 'Read workspace file', connected: false, approval: false, description: 'Requires a connected local workspace bridge.' },
  { id: 'writeFile', label: 'Write workspace file', connected: false, approval: true, description: 'Requires a connected local workspace bridge.' },
  { id: 'listDirectory', label: 'Inspect project directory', connected: false, approval: false, description: 'Requires a connected local workspace bridge.' },
  { id: 'runCommand', label: 'Run terminal command', connected: false, approval: true, description: 'Requires a connected local workspace bridge.' },
  { id: 'installDependency', label: 'Install dependency', connected: false, approval: true, description: 'Requires a connected local workspace bridge.' },
  { id: 'runTests', label: 'Run project tests', connected: false, approval: false, description: 'Requires a connected local workspace bridge.' },
  { id: 'git', label: 'Git operation', connected: false, approval: true, description: 'Requires a connected local workspace bridge.' },
  { id: 'database', label: 'Database operation', connected: false, approval: true, description: 'Requires explicit authorization and a connected database tool.' },
  { id: 'deploy', label: 'Deploy', connected: false, approval: true, description: 'Requires explicit authorization and a connected deployment integration.' },
]);

export function defaultToolManifest() {
  return DEFAULT_TOOLS.map(tool => ({ ...tool }));
}

function cleanText(value, max = 400) {
  return String(value ?? '').trim().slice(0, max);
}

function cleanList(value, maxItems = 12, itemMax = 300) {
  if (!Array.isArray(value)) return [];
  return value
    .map(item => cleanText(typeof item === 'object' ? (item?.title || item?.name || item?.text || '') : item, itemMax))
    .filter(Boolean)
    .slice(0, maxItems);
}

function uniquePush(list, value) {
  const text = cleanText(value, 500);
  if (!text || list.includes(text)) return;
  list.push(text);
}

export function isComplexRequest(text, options = {}) {
  const value = String(text || '').trim();
  if (!value) return false;
  if (options.force === true) return true;

  const explicitBuild = /\b(build|create|develop|implement|design|architect|refactor|migrate|debug|fix|deploy|launch|set up|add .*feature|write .*(app|website|system|tool|worker|api))\b/i.test(value) ||
    /(បង្កើត|អភិវឌ្ឍ|អនុវត្ត|រចនា|ជួសជុល|ដាក់ឱ្យដំណើរការ|កែលម្អ|បន្ថែម)/.test(value);
  if (!explicitBuild) return false;

  const projectNoun = /\b(project|system|app|website|web site|site|landing page|page|screen|api|worker|platform|pipeline|tool|module|feature|database|dashboard|agent|repository|service|server|cli|library|package|workflow)\b/i.test(value) ||
    /(គម្រោង|ប្រព័ន្ធ|កម្មវិធី|គេហទំព័រ|ទំព័រ|មុខងារ|ឃ្លាំងកូដ)/.test(value);
  const multiStep = /\b(then|after|step|phase|milestone|workflow|test|tests|testing|deploy|deployment|documentation|docs)\b/i.test(value) ||
    /\n\s*(?:[-*]|\d+[.)])/.test(value) ||
    /(ជំហាន|ដំណាក់|ផែនការ|លំដាប់|សាកល្បង|ដាក់ឱ្យដំណើរការ)/.test(value);

  if (options.hasAttachment === true) return true;
  return projectNoun || multiStep || value.length > 90;
}

export function extractAgentPlan(text) {
  const source = String(text || '');
  const pattern = /```agent-plan\s*\n([\s\S]*?)```/gi;
  let match;
  let last = null;
  while ((match = pattern.exec(source)) !== null) last = match;
  if (!last) return null;
  try {
    const data = JSON.parse(last[1].trim());
    if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
    return { plan: data, block: last[0] };
  } catch {
    return null;
  }
}

export function stripAgentPlanBlocks(text) {
  return String(text || '')
    .replace(/```agent-plan\s*\n[\s\S]*?```/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function normalizePlan(input, options = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const tools = Array.isArray(options.tools) ? options.tools : defaultToolManifest();
  const toolMap = new Map(tools.map(tool => [cleanText(tool?.id, 60).toLowerCase(), tool]));
  const rawPhases = Array.isArray(source.phases) && source.phases.length
    ? source.phases
    : [{ title: 'Implementation', tasks: Array.isArray(source.tasks) ? source.tasks : [] }];

  const usedIds = new Set();
  const phases = rawPhases.slice(0, 12).map((rawPhase, phaseIndex) => {
    const phase = rawPhase && typeof rawPhase === 'object' ? rawPhase : {};
    let phaseId = cleanText(phase.id, 80) || `phase_${phaseIndex + 1}`;
    if (usedIds.has(phaseId)) phaseId = `${phaseId}_${phaseIndex + 1}`;
    usedIds.add(phaseId);
    const rawTasks = Array.isArray(phase.tasks) ? phase.tasks : [];
    const tasks = rawTasks.slice(0, 20).map((rawTask, taskIndex) => {
      const item = rawTask && typeof rawTask === 'object' ? rawTask : {};
      let taskId = cleanText(item.id, 80) || `${phaseId}_task_${taskIndex + 1}`;
      if (usedIds.has(taskId)) taskId = `${taskId}_${taskIndex + 1}`;
      usedIds.add(taskId);

      const toolId = cleanText(item.tool || item.toolId || 'chat', 60).toLowerCase();
      const tool = toolMap.get(toolId);
      const blocked = !tool || tool.connected !== true;
      const inputData = item.input && typeof item.input === 'object' && !Array.isArray(item.input)
        ? Object.fromEntries(Object.entries(item.input).slice(0, 20).map(([key, value]) => [cleanText(key, 40), cleanText(typeof value === 'object' ? JSON.stringify(value) : value, 800)]))
        : {};

      return {
        id: taskId,
        title: cleanText(item.title || item.name, 200) || 'Untitled task',
        description: cleanText(item.description || item.detail, 1000),
        tool: toolId,
        toolLabel: cleanText(tool?.label || toolId, 120),
        approval: Boolean(item.requiresApproval ?? tool?.approval ?? false),
        dependencies: cleanList(item.dependencies || item.dependsOn, 10, 80),
        acceptance: cleanText(item.acceptance || item.acceptanceCriteria || item.verify, 500),
        input: inputData,
        status: blocked ? TASK_STATUS.BLOCKED : TASK_STATUS.PENDING,
        blocker: blocked ? (tool ? 'TOOL_NOT_CONNECTED' : 'UNKNOWN_TOOL') : '',
        lastResult: null,
      };
    });
    return {
      id: phaseId,
      title: cleanText(phase.title || phase.name, 180) || `Phase ${phaseIndex + 1}`,
      summary: cleanText(phase.summary || phase.description, 700),
      tasks,
    };
  }).filter(phase => phase.tasks.length);

  const now = Number.isFinite(options.now) ? options.now : Date.now();
  return {
    id: cleanText(source.id, 80) || options.id || `agent_${now.toString(36)}`,
    request: cleanText(options.request || source.request, 4000),
    title: cleanText(source.title, 180) || 'Agent project',
    overview: cleanText(source.overview || source.summary, 2000),
    architecture: cleanText(source.architecture || source.technicalArchitecture, 2000),
    clarifications: cleanList(source.clarifications || source.questions, 10, 400),
    assumptions: cleanList(source.assumptions, 10, 400),
    objectives: cleanList(source.objectives || source.mainObjectives, 12, 400),
    testing: cleanList(source.testing || source.testingStrategy, 12, 500),
    deliverables: cleanList(source.deliverables, 12, 500),
    decisions: cleanList(source.decisions || source.technicalDecisions, 12, 500),
    knownLimitations: cleanList(source.knownLimitations || source.limitations, 12, 500),
    deploymentStatus: cleanText(source.deploymentStatus, 300) || 'Not deployed by this workspace',
    source: cleanText(source.source, 40) || 'model',
    phases,
    filesChanged: cleanList(source.filesChanged, 30, 500),
    tests: cleanList(source.tests, 30, 500),
    activity: [],
    paused: false,
    createdAt: now,
    updatedAt: now,
  };
}

export function createLocalPlan(request, options = {}) {
  const text = String(request || '').trim();
  const tools = Array.isArray(options.tools) ? options.tools : defaultToolManifest();
  const tasks = [{
    id: 'discover_requirements',
    title: options.hasAttachment ? 'Inspect the request and attached document' : 'Clarify the objective and constraints',
    tool: options.hasAttachment ? 'readDocument' : 'chat',
    description: 'Confirm the objective, missing information, constraints, and first verifiable deliverable.',
    acceptance: 'A concise requirement summary and any blocking questions are recorded.',
    dependencies: [],
  }, {
    id: 'research_approach',
    title: 'Research the appropriate approach',
    tool: 'webSearch',
    description: 'Use current web evidence to choose an approach that fits the existing project.',
    acceptance: 'At least one grounded finding is recorded with a source or explicit evidence summary.',
    dependencies: ['discover_requirements'],
  }];
  return normalizePlan({
    id: options.id,
    request: text,
    title: cleanText(text, 80) || 'Agent project',
    overview: 'A conservative starter plan created locally because the model did not return an agent-plan block.',
    objectives: ['Understand the request', 'Choose a grounded approach', 'Identify the next safe action'],
    phases: [{ id: 'discovery', title: 'Discovery', tasks }],
    source: 'local-fallback',
  }, { tools, request: text, now: options.now });
}

export function flattenTasks(plan) {
  if (!plan || !Array.isArray(plan.phases)) return [];
  return plan.phases.flatMap(phase => Array.isArray(phase.tasks) ? phase.tasks : []);
}

export function calculateProgress(plan) {
  const tasks = flattenTasks(plan);
  const counts = {
    total: tasks.length,
    completed: 0,
    running: 0,
    pending: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
  };
  tasks.forEach(task => {
    const key = TASK_STATUS[task?.status?.toUpperCase?.()] || TASK_STATUS.PENDING;
    counts[key] += 1;
  });
  return {
    ...counts,
    percent: counts.total ? Math.round((counts.completed / counts.total) * 100) : 0,
    verifiedOnly: true,
  };
}

export function nextTask(plan) {
  const tasks = flattenTasks(plan);
  const completed = new Set(tasks.filter(task => task.status === TASK_STATUS.COMPLETED).map(task => task.id));
  return tasks.find(task =>
    task.status === TASK_STATUS.PENDING &&
    task.dependencies.every(dependency => completed.has(dependency))
  ) || null;
}

export function currentPhase(plan) {
  if (!plan || !Array.isArray(plan.phases)) return null;
  for (const phase of plan.phases) {
    const active = phase.tasks.find(task => [TASK_STATUS.PENDING, TASK_STATUS.RUNNING, TASK_STATUS.FAILED].includes(task.status));
    if (active) return phase;
  }
  return null;
}

export function addActivity(plan, entry = {}) {
  if (!plan || typeof plan !== 'object') return;
  if (!Array.isArray(plan.activity)) plan.activity = [];
  plan.activity.unshift({
    id: cleanText(entry.id, 80) || `activity_${Date.now().toString(36)}`,
    at: cleanText(entry.at, 40) || new Date().toISOString(),
    type: cleanText(entry.type, 60) || 'info',
    taskId: cleanText(entry.taskId, 80),
    message: cleanText(entry.message || entry.evidence, 1000),
  });
  plan.activity = plan.activity.slice(0, 100);
}

export function applyTaskResult(plan, taskId, result = {}) {
  const task = flattenTasks(plan).find(item => item.id === taskId);
  if (!task) return null;

  const evidence = cleanText(result.evidence?.summary || result.evidence || result.summary || result.output || result.message, 2000);
  const ok = result.ok === true && evidence.length > 0;
  const status = ok
    ? TASK_STATUS.COMPLETED
    : (result.status === TASK_STATUS.BLOCKED || result.blockerCode)
      ? TASK_STATUS.BLOCKED
      : result.status === TASK_STATUS.SKIPPED
        ? TASK_STATUS.SKIPPED
        : TASK_STATUS.FAILED;

  task.status = status;
  task.blocker = status === TASK_STATUS.BLOCKED ? cleanText(result.blockerCode || result.blocker || 'BLOCKED', 80) : '';
  task.lastResult = {
    ok,
    status,
    evidence,
    files: cleanList(result.files, 20, 400),
    tests: cleanList(result.tests, 20, 400),
    at: cleanText(result.at, 40) || new Date().toISOString(),
  };

  if (ok) {
    task.lastResult.files.forEach(file => uniquePush(plan.filesChanged || (plan.filesChanged = []), file));
    task.lastResult.tests.forEach(test => uniquePush(plan.tests || (plan.tests = []), test));
  }

  addActivity(plan, {
    type: `task_${status}`,
    taskId: task.id,
    message: evidence || result.message || `Task marked ${status}.`,
  });
  plan.updatedAt = Date.now();
  return task;
}

export function setPaused(plan, paused) {
  if (!plan || typeof plan !== 'object') return;
  plan.paused = Boolean(paused);
  plan.updatedAt = Date.now();
  addActivity(plan, { type: plan.paused ? 'paused' : 'resumed', message: plan.paused ? 'Execution paused.' : 'Execution resumed.' });
}

export function setRunningTask(plan, taskId) {
  const task = flattenTasks(plan).find(item => item.id === taskId);
  if (!task) return null;
  task.status = TASK_STATUS.RUNNING;
  addActivity(plan, { type: 'task_running', taskId: task.id, message: `Running: ${task.title}` });
  return task;
}

export function completionReport(plan) {
  const tasks = flattenTasks(plan);
  const progress = calculateProgress(plan);
  const outstanding = tasks.filter(task => task.status !== TASK_STATUS.COMPLETED);
  return {
    originalRequirements: plan?.request || '',
    completedFeatures: tasks.filter(task => task.status === TASK_STATUS.COMPLETED).map(task => task.title),
    filesChanged: Array.isArray(plan?.filesChanged) ? [...plan.filesChanged] : [],
    tests: Array.isArray(plan?.tests) ? [...plan.tests] : [],
    knownLimitations: Array.isArray(plan?.knownLimitations) ? [...plan.knownLimitations] : [],
    deploymentStatus: plan?.deploymentStatus || 'Not deployed by this workspace',
    remainingTasks: outstanding.map(task => ({ id: task.id, title: task.title, status: task.status, blocker: task.blocker || '' })),
    percent: progress.percent,
    complete: progress.percent === 100 && outstanding.length === 0,
  };
}

export function planToPrompt(plan) {
  const progress = calculateProgress(plan);
  const lines = [
    `Project: ${plan?.title || 'Untitled'} (${progress.percent}% verified complete)`,
    `Request: ${plan?.request || ''}`,
  ];
  if (plan?.overview) lines.push(`Overview: ${plan.overview}`);
  (plan?.assumptions || []).forEach(item => lines.push(`Assumption: ${item}`));
  (plan?.phases || []).forEach(phase => {
    lines.push(`Phase ${phase.title}:`);
    (phase.tasks || []).forEach(task => lines.push(`- ${task.id} [${task.status}] ${task.title} (tool: ${task.tool})`));
  });
  return lines.join('\n').slice(0, 6000);
}
