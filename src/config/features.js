/**
 * Catalogue of gateable modules. Each key here corresponds to a row in the
 * `features` table (synced by the seed script) and is what route modules pass
 * to requireFeature(). Which plans include which features is data, managed
 * by the Super Admin at runtime; the list of modules itself is code, because
 * a feature without code behind it can't do anything.
 */
const FEATURES = Object.freeze({
  PROJECTS: 'projects',
  TASKS: 'tasks',
  REPORTS: 'reports',
  AUDIT_LOGS: 'audit_logs',
});

const FEATURE_CATALOG = [
  { key: FEATURES.PROJECTS, name: 'Projects', description: 'Create and manage projects' },
  { key: FEATURES.TASKS, name: 'Tasks', description: 'Tasks inside projects, with assignees and statuses' },
  { key: FEATURES.REPORTS, name: 'Reports', description: 'Analytics summary of projects, tasks and members' },
  { key: FEATURES.AUDIT_LOGS, name: 'Audit Logs', description: 'Who changed what, and when, inside the tenant' },
];

module.exports = { FEATURES, FEATURE_CATALOG };
