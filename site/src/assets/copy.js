// The install command's copy button. The button is hidden in the HTML, so a
// page without this script keeps the command as plain selectable text.
const STATUS_MS = 2000;

for (const button of document.querySelectorAll('[data-copy]')) {
  const source = document.getElementById(button.dataset.copy);
  const status = button.parentElement.querySelector('.copy-status');
  if (!source || !navigator.clipboard) continue;
  let timer;
  button.hidden = false;
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(source.textContent.trim());
      status.textContent = 'Copied';
    } catch {
      status.textContent = 'Not copied';
    }
    clearTimeout(timer);
    timer = setTimeout(() => (status.textContent = ''), STATUS_MS);
  });
}
