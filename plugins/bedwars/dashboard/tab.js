/* The enemy teams of the running game, strongest first. */

const cssColor = (code) => `var(--mc-${code[1]})`;

export default ({ root, element, gameText }) => {
  const sheet = element('link');
  sheet.rel = 'stylesheet';
  sheet.href = new URL('tab.css', import.meta.url);
  const box = element('div');
  root.append(sheet, box);

  const unknown = () => element('span', 'unknown', '—');

  function teamSection(team) {
    const section = element('section', 'team');
    const head = element('div', 'team-head');
    const meter = element('div', 'meter');
    meter.style.setProperty('--value', team.threat ?? 0);
    meter.style.setProperty('--fill', cssColor(team.color));
    head.append(
      element('h3', 'mc-' + team.color[1], team.name), meter,
      team.threat === null ? unknown() : element('strong', 'mc-' + team.threatColor[1], String(team.threat)),
    );
    section.append(head);
    if (!team.players.length) {
      section.append(element('p', 'unknown', 'Players not known yet'));
      return section;
    }

    const table = element('table', 'table');
    const titles = element('tr');
    for (const title of ['Player', 'Stars', 'FKDR', 'WLR', 'Threat']) {
      const cell = element('th', '', title);
      cell.scope = 'col';
      titles.append(cell);
    }
    table.createTHead().append(titles);
    table.createTBody().append(...team.players.map(playerRow));
    section.append(table);
    return section;
  }

  function playerRow(player) {
    const row = element('tr');
    const name = element('th', '', player.name);
    name.scope = 'row';
    if (player.nicked) {
      const nick = element('span', 'badge mc-7');
      nick.append(element('span', 'icon icon-nick'), 'Nicked');
      name.append(' ', nick);
    }
    if (player.badges) name.append(' ', gameText(player.badges));
    row.append(name);
    for (const value of [player.stars, player.fkdr, player.wlr, player.threat]) {
      const cell = element('td');
      cell.append(value === null ? unknown() : gameText(value));
      row.append(cell);
    }
    return row;
  }

  return (teams) => {
    if (!teams?.length) {
      box.replaceChildren(element('p', 'unknown', teams
        ? 'No enemy team to show right now.'
        : 'No BedWars game to show. The enemy teams show up here once one starts.'));
      return;
    }

    const content = teams.map(teamSection);
    const [best, next] = teams.filter((team) => team.threat !== null);
    if (best) {
      const threat = element('p', 'plate filled', `Threat ${best.threat}` + (next ? `, next is ${next.name} with ${next.threat}` : ''));
      threat.style.setProperty('--fill', cssColor(best.color));
      const hero = element('div', 'strongest');
      hero.append(element('p', 'soft', 'Strongest enemy team still alive'), element('h2', 'hero mc-' + best.color[1], best.name), threat);
      content.unshift(hero);
    }
    box.replaceChildren(...content);
  };
};
