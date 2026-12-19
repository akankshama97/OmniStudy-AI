import crypto from 'crypto';

const jobs = new Map();
const JOB_TTL_MS = 30 * 60 * 1000;

function pruneExpiredJobs() {
  const now = Date.now();
  for (const [id, job] of jobs.entries()) {
    if (now - job.updatedAt > JOB_TTL_MS) {
      jobs.delete(id);
    }
  }
}

/**
 * Starts an asynchronous background task and returns a lightweight job descriptor immediately
 * so reverse proxies (Cloudflare / Render 100s timeout) never drop long AI pipelines.
 */
export function startBackgroundJob(type, runner) {
  pruneExpiredJobs();
  const id = `${type}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const job = {
    id,
    type,
    status: 'running',
    step: 'Initializing AI pipeline...',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    result: null,
    error: null,
    code: null,
    httpStatus: 200
  };
  jobs.set(id, job);

  const updateStep = (step) => {
    const cur = jobs.get(id);
    if (cur && cur.status === 'running') {
      cur.step = step;
      cur.updatedAt = Date.now();
    }
  };

  Promise.resolve()
    .then(() => runner(updateStep))
    .then((result) => {
      const cur = jobs.get(id);
      if (cur) {
        cur.status = 'done';
        cur.step = 'Completed!';
        cur.result = result;
        cur.updatedAt = Date.now();
      }
    })
    .catch((err) => {
      const cur = jobs.get(id);
      if (cur) {
        const status = err.status === 401 || err.code === 'MISSING_API_KEY' || err.code === 'INVALID_API_KEY'
          ? 401
          : (err.status === 429 || /quota|rate limit/i.test(err.message || ''))
          ? 429
          : (err.status && err.status >= 400 && err.status < 600 ? err.status : 500);
        cur.status = 'error';
        cur.error = status === 429
          ? 'AI rate limit reached. Please wait 30 seconds and try again.'
          : (err.message || 'Processing failed.');
        cur.code = err.code || (status === 429 ? 'RATE_LIMIT' : 'JOB_ERROR');
        cur.httpStatus = status;
        cur.updatedAt = Date.now();
      }
    });

  return job;
}

export function getBackgroundJob(id) {
  pruneExpiredJobs();
  return jobs.get(id) || null;
}
