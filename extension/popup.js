// TuneOut Popup Script

document.addEventListener('DOMContentLoaded', async () => {
  const storage = (globalThis.browser ?? chrome).storage.local;
  const data = await storage.get(['disabledSites', 'stats', 'llmApiKeys', 'llmProvider']);
  const toggles = [...document.querySelectorAll('input[data-site]')];

  for (const toggle of toggles) {
    const site = toggle.dataset.site;
    toggle.checked = !data.disabledSites?.includes(site);
    toggle.addEventListener('change', () => {
      const disabledSites = toggles.filter(input => !input.checked).map(input => input.dataset.site);
      storage.set({ disabledSites });
    });
    document.getElementById(`stat-${site}`).textContent = data.stats?.sites?.[site] || 0;
  }
  document.getElementById('stat-total').textContent = data.stats?.total || 0;

  // Keep each provider's key separate so switching providers never reuses it.
  const provider = document.getElementById('llm-provider');
  const input = document.getElementById('llm-api-key');
  const status = document.getElementById('api-status');
  const keys = data.llmApiKeys || {};
  provider.value = data.llmProvider || 'anthropic';

  function showStatus() {
    status.classList.toggle('connected', Boolean(input.value.trim()));
    status.textContent = input.value.trim()
      ? 'API key configured. AI briefings enabled.'
      : 'No API key set. Headlines shown without summarization.';
  }

  function displayKey() {
    input.value = keys[provider.value] || '';
    showStatus();
  }

  provider.addEventListener('change', () => {
    displayKey();
    storage.set({ llmProvider: provider.value });
  });

  input.addEventListener('input', async () => {
    const name = provider.value;
    const key = input.value.trim();
    if (key) keys[name] = key;
    else delete keys[name];
    await storage.set({ llmApiKeys: keys });
    if (provider.value === name && input.value.trim() === key) showStatus();
  });

  displayKey();
});
