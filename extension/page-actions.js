/**
 * Self-contained function serialized into target tabs via chrome.scripting.executeScript.
 * Everything used at runtime must stay inside this function body.
 */
export async function runPageAction(action, params = {}) {
  const ROOT_PILL_ID = '__cb_status_pill__';

  function showPill(label) {
    try {
      let pill = document.getElementById(ROOT_PILL_ID);
      if (!pill) {
        pill = document.createElement('div');
        pill.id = ROOT_PILL_ID;
        Object.assign(pill.style, {
          position: 'fixed',
          top: '12px',
          right: '12px',
          zIndex: '2147483647',
          padding: '6px 12px',
          borderRadius: '999px',
          background: 'rgba(15, 23, 42, 0.92)',
          color: '#38bdf8',
          border: '1px solid rgba(56, 189, 248, 0.55)',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fontSize: '12px',
          fontWeight: '600',
          boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
          pointerEvents: 'none',
          transition: 'opacity 180ms ease',
        });
        document.documentElement.appendChild(pill);
      }
      pill.textContent = `Chrome Bridge • ${label}`;
      pill.style.opacity = '1';
      clearTimeout(window.__cbPillTimer);
      window.__cbPillTimer = setTimeout(() => {
        if (pill) pill.style.opacity = '0';
      }, 1500);
    } catch {}
  }

  function flashElement(el, label) {
    try {
      const rect = el.getBoundingClientRect();
      if (rect.width === 0 && rect.height === 0) return;
      const box = document.createElement('div');
      Object.assign(box.style, {
        position: 'fixed',
        left: `${Math.max(0, rect.left - 3)}px`,
        top: `${Math.max(0, rect.top - 3)}px`,
        width: `${rect.width + 6}px`,
        height: `${rect.height + 6}px`,
        borderRadius: '6px',
        border: '2px solid #22d3ee',
        background: 'rgba(34, 211, 238, 0.12)',
        boxShadow: '0 0 0 4px rgba(34, 211, 238, 0.2)',
        zIndex: '2147483647',
        pointerEvents: 'none',
        transition: 'opacity 300ms ease',
      });
      if (label) {
        const tag = document.createElement('span');
        tag.textContent = label;
        Object.assign(tag.style, {
          position: 'absolute',
          top: '-20px',
          left: '0',
          padding: '1px 6px',
          borderRadius: '4px',
          background: '#0f172a',
          color: '#22d3ee',
          fontFamily: 'system-ui, sans-serif',
          fontSize: '10px',
          fontWeight: '700',
          whiteSpace: 'nowrap',
        });
        box.appendChild(tag);
      }
      document.documentElement.appendChild(box);
      setTimeout(() => {
        box.style.opacity = '0';
        setTimeout(() => box.remove(), 320);
      }, 800);
    } catch {}
  }

  function isVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function resolveElement({ ref, selector }) {
    if (ref) {
      const cleanRef = String(ref).replace(/^@/, '').trim();
      const el = document.querySelector(`[data-cb-ref="${CSS.escape(cleanRef)}"]`);
      if (!el) {
        throw new Error(`Element ref '@${cleanRef}' not found. Run chrome_snapshot again to refresh refs.`);
      }
      return el;
    }
    if (selector) {
      const el = document.querySelector(selector);
      if (!el) {
        throw new Error(`Selector '${selector}' matched no elements`);
      }
      return el;
    }
    throw new Error('Provide either ref or selector');
  }

  function getElementLabel(el) {
    const aria = el.getAttribute('aria-label');
    if (aria) return aria.trim();
    const labelledBy = el.getAttribute('aria-labelledby');
    if (labelledBy) {
      const parts = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText?.trim())
        .filter(Boolean);
      if (parts.length) return parts.join(' ');
    }
    if (el.id) {
      const labelEl = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
      if (labelEl?.innerText?.trim()) return labelEl.innerText.trim();
    }
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text.slice(0, 80);
    return (
      el.getAttribute('placeholder') ||
      el.getAttribute('title') ||
      el.getAttribute('alt') ||
      el.getAttribute('name') ||
      ''
    ).trim();
  }

  if (action === 'snapshot') {
    showPill('snapshot');
    const maxElements = Number(params.maxElements ?? 150);
    const maxTextChars = Number(params.maxTextChars ?? 6000);

    document.querySelectorAll('[data-cb-ref]').forEach((el) => el.removeAttribute('data-cb-ref'));

    const candidateSelector = [
      'a[href]',
      'button',
      'input:not([type="hidden"])',
      'textarea',
      'select',
      '[role="button"]',
      '[role="link"]',
      '[role="textbox"]',
      '[role="checkbox"]',
      '[role="radio"]',
      '[role="switch"]',
      '[role="tab"]',
      '[role="menuitem"]',
      '[role="combobox"]',
      '[contenteditable="true"]',
      '[contenteditable=""]',
      '[tabindex]:not([tabindex="-1"])',
    ].join(',');

    const seen = new Set();
    const elements = [];
    let truncatedElements = 0;

    for (const el of document.querySelectorAll(candidateSelector)) {
      if (seen.has(el) || !isVisible(el)) continue;
      seen.add(el);

      if (elements.length >= maxElements) {
        truncatedElements += 1;
        continue;
      }

      const refId = `e${elements.length + 1}`;
      el.setAttribute('data-cb-ref', refId);
      const rect = el.getBoundingClientRect();
      const tag = el.tagName.toLowerCase();
      const type = el.getAttribute('type') || undefined;
      const role = el.getAttribute('role') || undefined;
      const label = getElementLabel(el);

      let value;
      if (tag === 'input' || tag === 'textarea' || tag === 'select') {
        value = (el.type || el.getAttribute('type') || '').toLowerCase() === 'password'
          ? '***'
          : String(el.value ?? '').slice(0, 120);
      }

      const entry = {
        ref: `@${refId}`,
        tag,
        ...(type ? { type } : {}),
        ...(role ? { role } : {}),
        ...(label ? { label } : {}),
        ...(value ? { value } : {}),
        ...(el.placeholder ? { placeholder: el.placeholder } : {}),
        ...(el.disabled ? { disabled: true } : {}),
        ...(tag === 'a' && el.href ? { href: el.href.slice(0, 160) } : {}),
        rect: {
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
          w: Math.round(rect.width),
          h: Math.round(rect.height),
        },
      };
      elements.push(entry);
    }

    const rawText = (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim();
    const text = maxTextChars > 0 ? rawText.slice(0, maxTextChars) : '';

    return {
      title: document.title,
      url: location.href,
      scroll: {
        x: Math.round(window.scrollX),
        y: Math.round(window.scrollY),
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
      },
      textTruncated: rawText.length > text.length,
      text,
      elements,
      truncatedElements,
    };
  }

  if (action === 'get_center') {
    const el = resolveElement(params);
    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    flashElement(el, params.label || 'target');
    showPill(params.label || 'target');
    const rect = el.getBoundingClientRect();
    return {
      cx: rect.left + rect.width / 2,
      cy: rect.top + rect.height / 2,
      tag: el.tagName.toLowerCase(),
      isContentEditable: Boolean(el.isContentEditable),
    };
  }

  if (action === 'click') {
    showPill('click');
    let target;
    let cx = params.x;
    let cy = params.y;

    if (params.ref || params.selector) {
      target = resolveElement(params);
      target.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      flashElement(target, 'click');
      const rect = target.getBoundingClientRect();
      cx = rect.left + rect.width / 2;
      cy = rect.top + rect.height / 2;
    } else if (typeof cx === 'number' && typeof cy === 'number') {
      target = document.elementFromPoint(cx, cy);
      if (!target) throw new Error(`No element at (${cx}, ${cy})`);
      flashElement(target, 'click');
    } else {
      throw new Error('Provide ref, selector, or (x, y)');
    }

    const buttonIndex = params.button === 'right' ? 2 : params.button === 'middle' ? 1 : 0;
    const clickCount = Number(params.clickCount || 1);
    const eventInit = {
      bubbles: true,
      cancelable: true,
      view: window,
      clientX: cx,
      clientY: cy,
      button: buttonIndex,
    };

    if (typeof target.focus === 'function') {
      target.focus({ preventScroll: true });
    }
    target.dispatchEvent(new PointerEvent('pointerdown', eventInit));
    target.dispatchEvent(new MouseEvent('mousedown', eventInit));
    target.dispatchEvent(new PointerEvent('pointerup', eventInit));
    target.dispatchEvent(new MouseEvent('mouseup', eventInit));

    if (buttonIndex === 2) {
      target.dispatchEvent(new MouseEvent('contextmenu', eventInit));
    } else {
      target.click();
      if (clickCount >= 2) {
        target.dispatchEvent(new MouseEvent('dblclick', { ...eventInit, detail: 2 }));
      }
    }

    return {
      clicked: true,
      tag: target.tagName.toLowerCase(),
      label: getElementLabel(target),
      x: Math.round(cx),
      y: Math.round(cy),
    };
  }

  if (action === 'type') {
    showPill('type');
    const el = resolveElement(params);
    el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
    flashElement(el, 'type');
    el.focus({ preventScroll: true });

    const text = String(params.text ?? '');
    const clear = params.clear !== false;

    if (el.isContentEditable) {
      if (clear) {
        el.textContent = '';
      }
      el.textContent = (el.textContent || '') + text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    } else {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
      const nextValue = clear ? text : `${el.value || ''}${text}`;
      if (descriptor?.set) {
        descriptor.set.call(el, nextValue);
      } else {
        el.value = nextValue;
      }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (params.pressEnter) {
      const keyInit = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
      el.dispatchEvent(new KeyboardEvent('keydown', keyInit));
      el.dispatchEvent(new KeyboardEvent('keypress', keyInit));
      el.dispatchEvent(new KeyboardEvent('keyup', keyInit));
      if (el.form && typeof el.form.requestSubmit === 'function') {
        try {
          el.form.requestSubmit();
        } catch {}
      }
    }

    return {
      typed: true,
      tag: el.tagName.toLowerCase(),
      length: text.length,
    };
  }

  if (action === 'select') {
    showPill('select');
    const el = resolveElement(params);
    if (el.tagName.toLowerCase() !== 'select') {
      throw new Error(`Target element is <${el.tagName.toLowerCase()}>, expected <select>`);
    }
    el.scrollIntoView({ behavior: 'instant', block: 'center' });
    flashElement(el, 'select');

    const options = Array.from(el.options);
    const match = options.find((opt) => {
      if (params.value !== undefined && opt.value === params.value) return true;
      if (params.label !== undefined && opt.textContent.trim() === params.label) return true;
      return false;
    });
    if (!match) {
      throw new Error(`No matching <option> found for value='${params.value ?? ''}' label='${params.label ?? ''}'`);
    }

    el.value = match.value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return { selectedValue: match.value, selectedLabel: match.textContent.trim() };
  }

  if (action === 'press_key_dom') {
    showPill(`key: ${params.key}`);
    const target = document.activeElement || document.body;
    const init = {
      key: params.key,
      code: params.key.length === 1 ? `Key${params.key.toUpperCase()}` : params.key,
      ctrlKey: Boolean(params.ctrl),
      altKey: Boolean(params.alt),
      shiftKey: Boolean(params.shift),
      metaKey: Boolean(params.meta),
      bubbles: true,
      cancelable: true,
    };
    target.dispatchEvent(new KeyboardEvent('keydown', init));
    target.dispatchEvent(new KeyboardEvent('keyup', init));
    return { pressed: params.key };
  }

  if (action === 'scroll') {
    showPill('scroll');
    if (params.ref || params.selector) {
      const el = resolveElement(params);
      el.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
      flashElement(el, 'scroll');
    } else {
      const amount = Number(params.amount ?? 600);
      const dir = params.direction || 'down';
      if (dir === 'top') window.scrollTo(0, 0);
      else if (dir === 'bottom') window.scrollTo(0, document.documentElement.scrollHeight);
      else if (dir === 'up') window.scrollBy(0, -amount);
      else window.scrollBy(0, amount);
    }
    return {
      x: Math.round(window.scrollX),
      y: Math.round(window.scrollY),
      height: document.documentElement.scrollHeight,
    };
  }

  if (action === 'wait') {
    showPill('wait');
    if (params.ms && !params.selector && !params.text) {
      await new Promise((r) => setTimeout(r, params.ms));
      return { waitedMs: params.ms };
    }

    const timeoutMs = Number(params.timeoutMs ?? 10000);
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (params.selector) {
        const el = document.querySelector(params.selector);
        if (el && isVisible(el)) {
          return { matched: 'selector', selector: params.selector };
        }
      }
      if (params.text) {
        if ((document.body?.innerText || '').includes(params.text)) {
          return { matched: 'text', text: params.text };
        }
      }
      await new Promise((r) => setTimeout(r, 150));
    }

    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${params.selector || params.text}`);
  }

  throw new Error(`Unknown page action: ${action}`);
}
