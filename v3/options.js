const $ = (id) => document.getElementById(id);
chrome.storage.local.get(['geminiApiKey', 'geminiModel']).then(({ geminiApiKey, geminiModel }) => {
  if (geminiApiKey) $('key').value = geminiApiKey;
  $('model').value = geminiModel || 'gemini-3.5-flash-lite';
});
$('save').addEventListener('click', async () => {
  await chrome.storage.local.set({
    geminiApiKey: $('key').value.trim(),
    geminiModel: $('model').value.trim() || 'gemini-3.5-flash-lite',
  });
  $('status').textContent = 'Saved.';
});
