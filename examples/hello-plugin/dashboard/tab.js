// Runs in the browser. Called once, and what it returns with each `api.dashboard.show()`.
export default ({ root, element, send }) => {
  const count = element('p', 'hero');
  const reset = element('button', 'button', 'Start over');
  reset.type = 'button';
  reset.addEventListener('click', () => send('reset'));
  root.append(count, reset);

  return (data) => { count.textContent = `Hellos: ${data?.heard ?? 0}`; };
};
