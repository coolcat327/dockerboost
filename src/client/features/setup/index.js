import { messages } from './messages.js';
import { createSetupCommand, createRestoreCommand } from './setup-command.js';

export const feature = {
  id: 'setup',
  messages,
  init({ panel }) {
    const origin = window.location.origin;
    panel.querySelector('#setup-command').textContent = createSetupCommand(origin);
    panel.querySelector('#restore-command').textContent = createRestoreCommand();
    panel.querySelector('#manual-mirror').textContent = JSON.stringify({ 'registry-mirrors': [origin] }, null, 2);
    return { setLanguage(message) {
      for (const node of panel.querySelectorAll('[data-setup]')) node.textContent = message[node.dataset.setup];
    } };
  }
};
