/* The enemy teams of the running game, strongest first, and the games before it. */

const cssColor = (code) => `var(--mc-${code[1]})`;

export default ({ root, element, gameText }) => {
  const sheet = element('link');
  sheet.rel = 'stylesheet';
  sheet.href = new URL('tab.css', import.meta.url);
  const box = element('div');
  const history = element('section', 'games');
  root.append(sheet, box, history);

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
    table.createTHead().append(titleRow(['Player', 'Stars', 'FKDR', 'WLR', 'Threat']));
    table.createTBody().append(...team.players.map(playerRow));
    section.append(table);
    return section;
  }

  function titleRow(titles) {
    const row = element('tr');
    for (const title of titles) {
      const cell = element('th', '', title);
      cell.scope = 'col';
      row.append(cell);
    }
    return row;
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

  const RESULTS = { won: ['Won', 'mc-a'], lost: ['Lost', 'mc-c'], left: ['Left', 'mc-e'] };

  function day(date) {
    const today = new Date();
    if (date.toDateString() === today.toDateString()) return 'Today';
    today.setDate(today.getDate() - 1);
    return date.toDateString() === today.toDateString() ? 'Yesterday' : date.toLocaleDateString();
  }

  function gameRows(game) {
    const row = element('tr');
    const ended = new Date(game.ended);
    const when = element('th', '', `${day(ended)} ${ended.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false })}`);
    when.scope = 'row';
    const seconds = Math.round((game.ended - game.started) / 1000);
    const time = game.started === null ? null : `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    row.append(when);
    for (const [value, color] of [RESULTS[game.result] ?? [null], [game.mode], [game.map], [time], [game.kills], [game.finals], [game.beds], [game.deaths]]) {
      const cell = element('td');
      // An empty mode or map is as good as none.
      cell.append(value === null || value === '' ? unknown() : element('span', color ?? '', String(value)));
      row.append(cell);
    }

    const more = [
      game.finalDeath && (game.finalKiller ? `Final killed by ${game.finalKiller}` : 'Final death'),
      game.winner && `Winner: ${game.winner}`,
    ].filter(Boolean);
    if (!more.length) return [row];
    const detail = element('tr', 'detail');
    const cell = element('td', '', more.join(' · '));
    cell.colSpan = 9;
    detail.append(cell);
    return [row, detail];
  }

  function drawHistory(games) {
    history.replaceChildren(element('h2', '', 'Game History'));
    if (!games.length) {
      history.append(element('p', 'unknown', 'No games yet. Each one is added here when it is over.'));
      return;
    }
    const table = element('table', 'table');
    table.createTHead().append(titleRow(['Ended', 'Result', 'Mode', 'Map', 'Time', 'Kills', 'Finals', 'Beds', 'Deaths']));
    table.createTBody().append(...games.flatMap(gameRows));
    // Nine columns do not fit on a phone, so they scroll, also with the keyboard.
    const scroller = element('div', 'scroller');
    scroller.tabIndex = 0;
    scroller.setAttribute('role', 'region');
    scroller.setAttribute('aria-label', 'Game History');
    scroller.append(table);
    history.append(scroller);
  }

  let drawn = null;
  return (data) => {
    drawTeams(data?.teams);
    // The teams change all the time. Drawing this again as well would undo the scrolling.
    const now = JSON.stringify([data?.games, new Date().toDateString()]);
    if (now !== drawn) drawHistory(data?.games ?? []);
    drawn = now;
  };

  function drawTeams(teams) {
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
  }
};
