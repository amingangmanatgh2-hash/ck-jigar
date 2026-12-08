/**
 * Worker entry point: fetch for the API + SPA, scheduled for cron automations and retention.
 */
import { app } from './app';
import type { AppEnv } from './lib/env';
import { prune, pruneBackups, setSetting, setting } from './lib/db';
import { runDueAutomations } from './routes/automations';

export default {
  fetch: (request: Request, env: AppEnv['Bindings'], ctx: ExecutionContext) => app.fetch(request, env, ctx),

  async scheduled(event: ScheduledController, env: AppEnv['Bindings'], ctx: ExecutionContext): Promise<void> {
    const at = new Date(event.scheduledTime);
    ctx.waitUntil(
      (async () => {
        const runs = await runDueAutomations(env, at);
        // retention once a day: the 03:00 UTC tick
        if (at.getUTCHours() === 3 && at.getUTCMinutes() < 5) {
          const keepRuns = Number((await setting(env.DB, 'retention.runs')) ?? 200);
          const keepBackups = Number((await setting(env.DB, 'retention.backups')) ?? 20);
          const pruned = await prune(env.DB, Number.isFinite(keepRuns) ? keepRuns : 200);
          const backups = await pruneBackups(env.DB, Number.isFinite(keepBackups) ? keepBackups : 20);
          console.log(JSON.stringify({ level: 'info', event: 'retention', runs, pruned, backups }));
          return;
        }
        console.log(JSON.stringify({ level: 'info', event: 'scheduled', cron: event.cron, runs }));
      })().catch((error) => console.error(JSON.stringify({ level: 'error', event: 'scheduled', message: (error as Error).message }))),
    );
  },
};
