import { messages } from './messages.js';

export const feature = {
  id: 'convert', messages,
  init({ panel, messages }) {
    const input = panel.querySelector('#convert-input'), output = panel.querySelector('#convert-output');
    const status = panel.querySelector('[data-convert-status]'), buttons = panel.querySelectorAll('.copy-all');
    let revision = 0, feedback = [];
    function render() {
      const m = messages();
      const failed = typeof feedback === 'string';
      status.textContent = failed ? m.errors[feedback] || m.errors.fallback : feedback.map(key => m[key]).join('\n');
      status.classList.toggle('is-error', failed);
      for (const button of buttons) button.disabled = !panel.querySelector('#' + button.dataset.copy).value;
    }
    async function update({ target: source, type, isComposing }) {
      const current = ++revision;
      const target = source === input ? output : input;
      target.value = '';
      for (const field of [input, output]) field.removeAttribute('aria-invalid');
      for (const button of buttons) button.classList.remove('is-copied');
      feedback = type === 'compositionstart' || isComposing || !source.value.trim() ? [] : ['working'];
      render();
      if (!feedback.length) return;
      const engine = await import('../../common/compose/converter.js').catch(() => null);
      if (current !== revision) return;
      try {
        if (!engine) throw new Error('load');
        const { output: text, warnings } = engine.convert(source.value, source === input ? 'run-to-compose' : 'compose-to-run');
        target.value = text;
        feedback = warnings.length ? warnings : ['ready'];
      } catch (error) {
        feedback = error.message || 'fallback';
        source.setAttribute('aria-invalid', 'true');
      }
      render();
    }
    for (const field of [input, output]) {
      for (const event of ['input', 'compositionstart', 'compositionend']) field.addEventListener(event, update);
    }
    render();
    return { setLanguage: render };
  }
};
