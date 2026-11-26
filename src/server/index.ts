import { Hono } from 'hono';
import type { AppBindings, AppEnv } from './types';
import { attachAuthContext } from './middleware/auth';
import { authRoutes } from './routes/auth';
import { uploadRoutes } from './routes/upload';
import { directRoutes, transferRoutes } from './routes/transfers';
import { driveRoutes } from './routes/drive';
import { adminRoutes } from './routes/admin';
import { runScheduledCleanup } from './services/deletion';

const app = new Hono<AppEnv>();

app.use('/api/*', attachAuthContext);
app.use('/d/*', attachAuthContext);

app.get('/api/health', (c) => {
  return c.json({ ok: true, app: c.env.APP_NAME || 'FrogTransfer', timestamp: Date.now() });
});

app.route('/api', authRoutes);
app.route('/api', uploadRoutes);
app.route('/api', transferRoutes);
app.route('/api', driveRoutes);
app.route('/api', adminRoutes);
app.route('/d', directRoutes);

app.notFound((c) => {
  if (c.req.path.startsWith('/api/')) {
    return c.json({ error: 'API 接口不存在' }, 404);
  }
  return c.text('Not Found', 404);
});

app.onError((err, c) => {
  console.error('[FrogTransfer API Error]', err);
  return c.json({ error: '服务器内部错误，请稍后重试' }, 500);
});

export default {
  fetch(request: Request, env: AppBindings, ctx: ExecutionContext) {
    return app.fetch(request, env, ctx);
  },
  async scheduled(_controller: ScheduledController, env: AppBindings, ctx: ExecutionContext) {
    ctx.waitUntil(
      runScheduledCleanup(env, 'system:cron').then((summary) => {
        console.log('[FrogTransfer Cron Cleanup]', JSON.stringify(summary));
      })
    );
  },
} satisfies ExportedHandler<AppBindings>;
