/* Every alert that went out, the newest at the bottom. */

export default ({ root, element, line }) => {
  root.classList.add('feed');
  return (alerts) => root.replaceChildren(...(alerts ?? []).map(({ time, player, check, vl }) => (
    line(time, element('span', 'icon icon-anticheat WARN'), element('span', 'text', `${player}, ${check}, VL ${vl}`)))));
};
