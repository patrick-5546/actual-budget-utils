/**
 * @import { ImportOutcome, NewPayees, PayeeToName, Preview, RecordedInterest } from '../import-api.ts'
 * @import { ImportedRow } from '../../workflow/import.ts'
 */

/** @type {<T extends Element>(selector: string) => T} */
const find = (selector) => {
  const element = document.querySelector(selector);
  if (!element) {
    throw new Error(`No ${selector}`);
  }
  return /** @type {any} */ (element);
};

/**
 * Create an element. Text is only ever added as text, never as HTML.
 * @template {keyof HTMLElementTagNameMap} K
 * @param {K} tag
 * @param {Partial<HTMLElementTagNameMap[K]>} props
 * @param {(Node | string)[]} children
 */
function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  Object.assign(element, props);
  element.append(...children);
  return element;
}

const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 });
const formatCents = (/** @type {number} */ cents) => money.format(cents / 100);
const plural = (/** @type {number} */ n, /** @type {string} */ what) =>
  `${n} ${what}${n === 1 ? '' : 's'}`;

/** @type {HTMLElement} */
const main = find('main');
/** @type {HTMLElement} */
const status = find('#status');
/** @type {HTMLElement} */
const problem = find('#error');

/** @type {{ name: string, text: string }[]} */
let files = [];
let since = suggestedSince();
/**
 * The new payees with their names as typed, which are saved on importing.
 * @type {{ payee: PayeeToName, name: string }[]}
 */
let naming = [];
/**
 * The names already in use, by their lowercase form.
 * @type {Map<string, string>}
 */
let known = new Map();

/** A week before the last import on this page, as an ISO date, if there was one. */
function suggestedSince() {
  const last = localStorage.getItem('lastImport');
  if (!last) {
    return '';
  }
  const date = new Date(`${last}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - 7);
  return date.toISOString().slice(0, 10);
}

/**
 * @template T
 * @param {string} name
 * @param {object} body
 * @returns {Promise<T>}
 */
async function call(name, body) {
  let response;
  try {
    response = await fetch(`/api/${name}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('No answer. Is `serve` still running in the terminal?');
  }
  const answer = await response.json();
  if (!response.ok) {
    throw new Error(answer.error);
  }
  return answer;
}

const chosen = () => ({
  files,
  since,
  names: naming.map(({ payee, name }) => ({
    key: payee.key,
    // Differences in case alone don't make a new name.
    payee: known.get(name.trim().toLowerCase()) ?? name,
    example: payee.description,
    past: payee.status === 'past',
  })),
});

/**
 * Run a step with the page locked, offering to run it again if it fails.
 * @param {string} message
 * @param {() => Promise<void>} task
 */
async function run(message, task) {
  problem.replaceChildren();
  status.textContent = message;
  main.inert = true;
  try {
    await task();
  } catch (error) {
    problem.replaceChildren(
      h('p', {}, error instanceof Error ? error.message : String(error)),
      h('button', { type: 'button', onclick: () => run(message, task) }, 'Try again'),
    );
    problem.scrollIntoView({ block: 'nearest' });
  } finally {
    status.textContent = '';
    main.inert = false;
  }
}

/**
 * @param {number} step
 * @param {string} title
 * @param {(Node | string)[]} content
 */
function show(step, title, ...content) {
  for (const [i, item] of [...find('.steps').children].entries()) {
    item.toggleAttribute('aria-current', i === step);
  }
  problem.replaceChildren();
  const heading = h('h2', { tabIndex: -1 }, title);
  main.replaceChildren(heading, ...content);
  // A locked page can't take the focus.
  main.inert = false;
  heading.focus();
}

const button = (
  /** @type {string} */ text,
  /** @type {() => unknown} */ onclick,
  className = 'primary',
) => h('button', { type: 'button', className, onclick }, text);

/**
 * What the labels in a table mean, by their class.
 * @param {Record<string, { label: string, meaning: string }>} labels
 */
const key = (labels) =>
  h(
    'dl',
    { className: 'key' },
    ...Object.entries(labels).flatMap(([kind, { label, meaning }]) => [
      h('dt', { className: `badge ${kind}` }, label),
      h('dd', {}, meaning),
    ]),
  );

// 1. Files

function showFiles() {
  const list = h('ul', { className: 'files' });
  const next = button('Continue', () =>
    run('Reading the files and naming new payees…', nameNewPayees),
  );

  const unset = h('span', { className: 'hint' });

  const update = () => {
    next.disabled = files.length === 0 || !since;
    // Some browsers show today's date in an empty box.
    unset.textContent = since ? '' : 'No date chosen yet';
    list.replaceChildren(
      ...files.map((file) =>
        h(
          'li',
          {},
          file.name,
          h(
            'button',
            {
              type: 'button',
              className: 'plain',
              ariaLabel: `Remove ${file.name}`,
              onclick: () => {
                files = files.filter((f) => f !== file);
                update();
              },
            },
            'Remove',
          ),
        ),
      ),
    );
  };

  const add = async (/** @type {Iterable<File>} */ added) => {
    for (const file of added) {
      const text = await file.text();
      if (!files.some((f) => f.name === file.name && f.text === text)) {
        files.push({ name: file.name, text });
      }
    }
    update();
  };

  const input = h('input', { type: 'file', multiple: true, accept: '.csv,text/csv' });
  input.addEventListener('change', () => {
    // Clearing it lets the same file be chosen again after it was removed.
    void add([...(input.files ?? [])]);
    input.value = '';
  });
  const drop = h(
    'label',
    { className: 'drop' },
    'Drop bank CSV files here',
    input,
    h('span', { className: 'button' }, 'Choose files'),
  );
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('over');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('over');
    void add(event.dataTransfer?.files ?? []);
  });

  const date = h('input', { type: 'date', value: since });
  date.addEventListener('change', () => {
    since = date.value;
    update();
  });

  show(
    0,
    'Choose the files',
    drop,
    list,
    h('label', { className: 'field' }, 'Ignore rows before', date, unset),
    h(
      'p',
      { className: 'hint' },
      'Pick a week before your last import. Rows that are already in are not added again.',
    ),
    h('div', { className: 'actions' }, next),
  );
  update();
}

// 2. New payees

/** The labels beside the names, and what they mean. */
const LABELS = {
  existing: {
    label: 'Existing name',
    meaning:
      'You already use this name for another bank description. Check these most closely, because ' +
      'a wrong one mixes two businesses.',
  },
  new: { label: 'New name', meaning: "You don't use this name yet." },
  past: {
    label: 'From Actual',
    meaning:
      'Your past transactions with this bank description have this payee. To change it, rename ' +
      "the payee in Actual, and in config/payees.csv if it's there, then click Continue.",
  },
  blank: {
    label: 'Left blank',
    meaning:
      "The name in grey will be used. It's the bank description without store numbers and codes.",
  },
};

async function nameNewPayees() {
  /** @type {NewPayees} */
  const found = await call('payees', { ...chosen(), names: [] });
  // Going back to the files and on again keeps what was typed, but not old suggestions.
  const typed = new Map(
    naming.flatMap(({ payee, name }) => (name === payee.payee ? [] : [[payee.key, name]])),
  );
  naming = found.payees.map((payee) => ({
    payee,
    name: (payee.status === 'past' ? undefined : typed.get(payee.key)) ?? payee.payee,
  }));
  known = new Map(found.names.map((name) => [name.toLowerCase(), name]));
  if (naming.length === 0) {
    await showPreview();
  } else {
    showNames(found.problem);
  }
}

/** @param {string} [llmProblem] */
function showNames(llmProblem) {
  const rows = naming.map((entry) => {
    const { payee } = entry;
    if (payee.status === 'past') {
      return [
        payee.description,
        h('span', { className: 'fixed' }, entry.name),
        h('span', { className: 'badge past' }, LABELS.past.label),
      ];
    }
    const input = h('input', {
      type: 'text',
      className: 'name',
      value: entry.name,
      placeholder: payee.fallback,
      ariaLabel: `Name for ${payee.description}`,
    });
    input.setAttribute('list', 'names');
    const badge = h('span', { className: 'badge' });
    const update = () => {
      entry.name = input.value;
      const name = input.value.trim().toLowerCase();
      const kind = !name ? 'blank' : known.has(name) ? 'existing' : 'new';
      badge.className = `badge ${kind}`;
      badge.textContent = LABELS[kind].label;
    };
    input.addEventListener('input', update);
    update();
    return [payee.description, input, badge];
  });

  show(
    1,
    `Name ${plural(rows.length, 'new payee')}`,
    ...(llmProblem
      ? [h('p', { className: 'notice' }, `The LLM couldn't suggest names: ${llmProblem}`)]
      : []),
    h(
      'p',
      {},
      'Check the suggested names, and change any that are wrong. Importing saves them for next time.',
    ),
    key(LABELS),
    h('datalist', { id: 'names' }, ...[...known.values()].map((value) => h('option', { value }))),
    table(['Bank description', 'Name', ''], rows),
    h(
      'div',
      { className: 'actions' },
      button('Back', showFiles, ''),
      button('Continue', () => run('Comparing the files with the budget…', showPreview)),
    ),
  );
}

/**
 * @param {string[]} titles
 * @param {(Node | string)[][]} rows
 */
function table(titles, rows) {
  return h(
    'div',
    { className: 'scroll' },
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, ...titles.map((title) => h('th', { scope: 'col' }, title)))),
      h(
        'tbody',
        {},
        ...rows.map((cells) => h('tr', {}, ...cells.map((cell) => h('td', {}, cell)))),
      ),
    ),
  );
}

// 3. Preview

async function showPreview() {
  // Replaces the message about the names when there are none to give.
  status.textContent = 'Comparing the files with the budget…';
  /** @type {Preview} */
  const preview = await call('preview', chosen());
  renderPreview(preview);
}

const STATUS = {
  new: {
    label: 'New',
    meaning:
      'Will be added. If the category is empty, you or the LLM can fill it in afterwards. A card ' +
      "payment that isn't a transfer needs that card's file in the same import.",
  },
  matched: {
    label: 'Matched',
    meaning:
      'Already in the budget, usually as the other side of a transfer. It keeps its payee and ' +
      'category. Check that they fit, because a match can be on amount alone.',
  },
  imported: { label: 'Already in', meaning: "Imported before, so it isn't added again." },
};

const count = (/** @type {Preview} */ { accounts }, /** @type {ImportedRow['status']} */ wanted) =>
  accounts.flatMap(({ rows }) => rows).filter((row) => row.status === wanted).length;

/** @param {ImportedRow} row */
function previewRow(row) {
  const details = [
    row.existing && `In the budget on ${row.existing.date}`,
    row.sameAs && `Same date and amount as ${row.sameAs}, already in the budget`,
    row.notes,
  ].filter((text) => text !== undefined && text !== null);
  return h(
    'tr',
    { className: row.status },
    h('td', {}, h('span', { className: `badge ${row.status}` }, STATUS[row.status].label)),
    h('td', { className: 'date' }, row.date),
    h(
      'td',
      { className: 'payee' },
      row.transfer ? `Transfer: ${row.payee}` : row.payee,
      ...details.map((text) => h('small', {}, text)),
    ),
    h('td', {}, row.category ?? ''),
    h('td', { className: 'amount' }, formatCents(row.amount)),
    h('td', { className: 'bank' }, row.description),
  );
}

/**
 * @param {Preview} preview
 * @param {string} [notice]
 */
function renderPreview(preview, notice) {
  // A payee renamed in Actual since the names were shown has its new name on going back.
  const past = new Map(preview.past.map(({ key, payee }) => [key, payee]));
  naming = naming.map(({ payee, name }) => {
    const now = past.get(payee.key);
    return now === undefined ? { payee, name } : { payee: { ...payee, payee: now }, name: now };
  });
  const [added, matched, imported] = [
    count(preview, 'new'),
    count(preview, 'matched'),
    count(preview, 'imported'),
  ];
  const titles = ['', 'Date', 'Payee', 'Category', 'Amount', 'Bank description'];
  const accounts = h(
    'table',
    { className: 'accounts' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        ...titles.map((title) =>
          h('th', { scope: 'col', className: title === 'Amount' ? 'amount' : '' }, title),
        ),
      ),
    ),
    ...preview.accounts.map(({ account, rows }) =>
      h(
        'tbody',
        { className: rows.every((row) => row.status === 'imported') ? 'imported' : '' },
        h(
          'tr',
          {},
          h('th', { scope: 'rowgroup', className: 'account', colSpan: titles.length }, account),
        ),
        ...rows.map(previewRow),
      ),
    ),
  );
  const showImported = h('input', { type: 'checkbox' });
  showImported.addEventListener('change', () =>
    accounts.classList.toggle('all', showImported.checked),
  );

  // Each account is compared by itself, so the import finds these pairs, not the preview.
  const importing = new Set(preview.accounts.map(({ account }) => account));
  const pairs = preview.accounts.some(({ rows }) =>
    rows.some((row) => row.status === 'new' && row.transfer && importing.has(row.payee)),
  );

  show(
    2,
    `${added} new, ${matched} matched, ${imported} already in`,
    ...(notice ? [h('p', { className: 'notice' }, notice)] : []),
    h(
      'p',
      {},
      `Check what importing rows since ${since} will do. If you change something in Actual or ` +
        'config/, click Refresh preview.',
    ),
    key({
      ...(added > 0 ? { new: STATUS.new } : {}),
      ...(matched > 0 ? { matched: STATUS.matched } : {}),
      ...(imported > 0 ? { imported: STATUS.imported } : {}),
    }),
    ...(pairs
      ? [
          h(
            'p',
            {},
            'A payment between two of these accounts can show as New under both, and one side may ' +
              'not say "Transfer" yet. Importing adds it once.',
          ),
        ]
      : []),
    ...(preview.accounts.some(({ rows }) => rows.some((row) => row.sameAs))
      ? [
          h(
            'p',
            {},
            'A new row with the same date and amount as a transaction already in the budget may ' +
              'be a duplicate. If it is, import it and delete the new copy in Actual. The old one ' +
              "has your category and notes, and the new one won't be imported again.",
          ),
        ]
      : []),
    ...(imported > 0
      ? [h('label', { className: 'check' }, showImported, `Show the ${imported} already in`)]
      : []),
    h('div', { className: 'scroll' }, accounts),
    ...otherFacts(preview),
    h(
      'div',
      { className: 'actions' },
      button('Back', () => (naming.length > 0 ? showNames() : showFiles()), ''),
      button('Refresh preview', () => run('Comparing the files with the budget…', showPreview), ''),
      button('Import', () =>
        run('Importing…', async () => {
          /** @type {ImportOutcome} */
          const outcome = await call('import', { ...chosen(), version: preview.version });
          if ('changed' in outcome) {
            renderPreview(
              outcome.changed,
              'Nothing was imported, because the budget or your settings changed since the ' +
                'preview. This is the new preview.',
            );
          } else {
            showDone(outcome);
          }
        }),
      ),
    ),
  );
}

/** @param {Preview} preview */
function otherFacts({ leftOut, venmoNotes }) {
  const facts = [
    ...(venmoNotes
      ? [
          `${venmoNotes.noted} of ${plural(venmoNotes.total, 'Venmo row')} got a note from the ` +
            'statements',
        ]
      : []),
    ...leftOut.map(([reason, n]) => `${plural(n, 'row')} left out: ${reason}`),
  ];
  return facts.length > 0
    ? [h('ul', { className: 'hint' }, ...facts.map((fact) => h('li', {}, fact)))]
    : [];
}

// 4. Done

/** @param {Extract<ImportOutcome, { imported: Preview }>} outcome */
function showDone({ imported, interest }) {
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  localStorage.setItem('lastImport', today.toISOString().slice(0, 10));
  show(
    3,
    `Imported ${count(imported, 'new')} new and ${count(imported, 'matched')} matched`,
    ...interest.flatMap(({ account, months }) => [
      h('h3', {}, `Interest for ${account}`),
      h(
        'p',
        {},
        'Enter each month from its statement. Enter 0 if there was none, and leave a month ' +
          'blank to be asked again next time.',
      ),
      ...months.map((month) => interestForm(account, month)),
    ]),
    h(
      'p',
      {},
      'Next, run ',
      h('code', {}, 'node src/cli.ts guess-categories'),
      ' for the rows without a category.',
    ),
    h(
      'div',
      { className: 'actions' },
      button(
        'Import more files',
        () => {
          files = [];
          naming = [];
          since = suggestedSince();
          showFiles();
        },
        '',
      ),
    ),
  );
}

/**
 * @param {string} account
 * @param {string} month
 */
function interestForm(account, month) {
  const input = h('input', { type: 'text', inputMode: 'decimal', required: true, size: 10 });
  const form = h(
    'form',
    { className: 'interest' },
    h('label', { className: 'field' }, month, input),
    h('button', {}, 'Save'),
  );
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    void run(`Saving the interest for ${month}…`, async () => {
      /** @type {RecordedInterest} */
      const saved = await call('interest', { account, month, amount: input.value });
      form.replaceWith(
        h(
          'p',
          {},
          `${month}: saved. The balance on ${saved.date} is ${formatCents(saved.balance)}. ` +
            'Is that what the statement says?',
        ),
      );
    });
  });
  return form;
}

// A file dropped beside the box would otherwise open instead of the page.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (event) => event.preventDefault());
}
showFiles();
