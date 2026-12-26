'use strict';

module.exports.default = class Hello {
  // Kept while the plugin is switched on, over any number of connections.
  heard = 0;

  // A new `api` for each time the plugin may run. What is registered here ends by itself.
  onEnable(api) {
    const { values } = api.config;
    const greet = (name) => api.ui.chat(`${api.ui.prefix} §a${values.greeting}, ${name}!`);
    const showCount = () => api.dashboard.show({ heard: this.heard });
    showCount();

    api.events.on('join', () => {
      if (values.onJoin) api.timers.after(1000, () => greet(api.client.username));
    });

    api.events.on('chat', ({ direction, message }) => {
      if (direction !== 's2c' || !/\bhello\b/i.test(message)) return;
      this.heard++;
      showCount();
    });

    api.commands.on('hello', ([name = api.client.username]) => greet(name));

    api.dashboard.onAction(() => {
      this.heard = 0;
      showCount();
    });
  }
};
