const app = document.getElementById('app')!;
app.textContent = 'Steal Squad — loading…';
fetch('/api/health')
  .then((r) => r.json())
  .then((j: { ok: boolean }) => {
    app.textContent = j.ok ? 'Steal Squad — worker OK' : 'Steal Squad — worker error';
  })
  .catch(() => (app.textContent = 'Steal Squad — worker unreachable'));
