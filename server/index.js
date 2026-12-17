// A normal server (PC or VM). On Vercel, api/index.js is used instead.
import app from './app.js';
import { startScheduler } from './scheduler.js';

const port = Number(process.env.PORT || 3000);
app.listen(port, () => {
  console.log(`PSM Tasks running on http://localhost:${port}`);
  if (process.env.DISABLE_SCHEDULER !== 'true') startScheduler();
});
