const _api = window.COUSINVERSE_API;
const $ = (id) => document.getElementById(id);
const _state = { token: null, me: null, family: null, members: [], tab: 'cousins', urls: [], view: 0 };

try {
  _state.token = sessionStorage.getItem('token');
} catch {}

/** Builds elements from text only, so nothing a cousin types can run as code. */
function el(tag, props = {}, ...children) {
  const _node = document.createElement(tag);
  for (const [_key, _value] of Object.entries(props)) {
    if (_key.startsWith('on')) _node.addEventListener(_key.slice(2), _value);
    else if (_key in _node) _node[_key] = _value;
    else _node.setAttribute(_key, _value);
  }
  _node.append(...children.filter((child) => child !== null && child !== undefined && child !== false));
  return _node;
}

let _toastTimer;
function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => ($('toast').hidden = true), 4000);
}

async function call(method, path, body, kind = 'json') {
  let _response;
  try {
    _response = await fetch(_api + path, {
      method,
      headers: { ...(_state.token && { authorization: `Bearer ${_state.token}` }), ...(body && { 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the server. Check your internet.');
  }
  if (_response.ok && kind === 'blob') return _response.blob();
  const _result = await _response.json().catch(() => ({}));
  if (_response.status === 401 && _state.token) signedOut();
  if (!_response.ok) throw new Error(_result.error || 'The server had a problem. Try again.');
  return _result;
}

function signedOut() {
  _state.token = null;
  try {
    sessionStorage.removeItem('token');
  } catch {}
  _state.view++;
  $('app').hidden = true;
  $('gate').hidden = false;
}

const nameOf = (id) => (id === _state.me.id ? 'You' : _state.members.find((one) => one.id === id)?.name ?? 'Removed cousin');
const when = (at) => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true });
function dot(id) {
  const _member = _state.members.find((one) => one.id === id);
  const _words = (_member?.name ?? '?').trim().split(/\s+/);
  const _letters = [..._words[0]][0] + (_words.length > 1 ? [..._words.at(-1)][0] : '');
  return el('span', { className: `dot c${_member?.color ?? 0}`, 'aria-hidden': 'true' }, _letters.toUpperCase());
}
const button = (label, onclick, className = 'plain') => el('button', { type: 'button', className, onclick }, label);
const head = (title, ...extra) => el('div', { className: 'head' }, el('h2', {}, title), ...extra);
const field = (label, props) => el('label', {}, label, el('input', props));

/** Runs a change, says what went wrong if it fails, and shows the page again. */
async function change(work, done) {
  try {
    await work();
    if (done) toast(done);
    await show(_state.tab);
    return true;
  } catch (error) {
    toast(error.message);
    return false;
  }
}

function ask({ title, body, action, danger, fields = [], run }) {
  const _dialog = $('dialog');
  const _submit = el('button', { className: danger ? 'danger' : '' }, action);
  const _form = el(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        _submit.disabled = true;
        const _ok = await run(Object.fromEntries(new FormData(_form)));
        _submit.disabled = false;
        if (_ok) _dialog.close();
      },
    },
    el('h2', {}, title),
    body && el('p', { className: 'quiet' }, body),
    ...fields,
    el('div', { className: 'acts' }, button('Cancel', () => _dialog.close()), _submit),
  );
  _dialog.replaceChildren(_form);
  _dialog.showModal();
}
const askDelete = (title, path, body = 'It goes away for everyone.') =>
  ask({ title, body, action: 'Delete', danger: true, run: () => change(() => call('DELETE', path), 'Deleted.') });

const _tabs = {
  async cousins() {
    const _rows = _state.members.map((one) =>
      el(
        'div',
        { className: 'row' },
        dot(one.id),
        el(
          'div',
          { className: 'text' },
          el('div', { className: 'name' }, one.name + (one.id === _state.me.id ? ' (you)' : '')),
          el('div', { className: 'quiet' }, [one.isAdmin && 'Admin', one.online ? 'In the app now' : one.walkieOn ? 'Walkie on' : 'Walkie off'].filter(Boolean).join(' · ')),
        ),
        one.id !== _state.me.id &&
          el(
            'div',
            { className: 'acts' },
            button(one.isAdmin ? 'Remove as admin' : 'Make admin', () =>
              ask({
                title: one.isAdmin ? `Remove ${one.name} as admin?` : `Make ${one.name} an admin?`,
                body: one.isAdmin ? '' : 'Admins can remove cousins and delete anything.',
                action: one.isAdmin ? 'Remove as admin' : 'Make admin',
                run: () => change(() => call('PATCH', `/api/members/${one.id}`, { isAdmin: !one.isAdmin }), 'Done.'),
              }),
            ),
            button('Set password', () =>
              ask({
                title: `New password for ${one.name}`,
                body: 'For someone who forgot it. They are signed out everywhere.',
                action: 'Set password',
                fields: [field('New password', { name: 'password', minLength: 6, maxLength: 128, required: true, autocomplete: 'off' })],
                run: (values) => change(() => call('PATCH', `/api/members/${one.id}`, values), 'Password set.'),
              }),
            ),
            button('Remove', () =>
              ask({
                title: `Remove ${one.name}?`,
                body: 'Their talks, messages, events and photos are deleted too. This cannot be undone.',
                action: 'Remove',
                danger: true,
                run: () => change(() => call('DELETE', `/api/members/${one.id}`), 'Removed.'),
              }), 'danger'),
          ),
      ),
    );
    return [head(`Cousins (${_rows.length})`), el('div', { className: 'rows' }, ..._rows)];
  },

  async talks() {
    const { talks: _talks } = await call('GET', '/api/talks');
    const _player = el('audio', { controls: true, hidden: true });
    const load = async (talk) => {
      const _url = URL.createObjectURL(await call('GET', `/api/talks/${talk.id}/audio.mp3`, null, 'blob'));
      _state.urls.push(_url);
      return _url;
    };
    const attempt = (work) => () => work().catch((error) => toast(error.message));
    const _rows = _talks.map((talk) =>
      el(
        'div',
        { className: 'row' },
        dot(talk.userId),
        el(
          'div',
          { className: 'text' },
          el('div', { className: 'name' }, nameOf(talk.userId)),
          el('div', { className: 'quiet' }, `${when(talk.startedAt)} · ${Math.max(1, Math.round(talk.ms / 1000))} seconds · Heard by ${talk.heardBy.length}`),
        ),
        el(
          'div',
          { className: 'acts' },
          button('Play', attempt(async () => {
            _player.src = await load(talk);
            _player.hidden = false;
            await _player.play();
          })),
          button('Download', attempt(async () => el('a', { href: await load(talk), download: `Walkie ${talk.id}.mp3` }).click())),
          button('Delete', () => askDelete('Delete this talk?', `/api/talks/${talk.id}`), 'danger'),
        ),
      ),
    );
    return [head('Talks', _player), _rows.length ? el('div', { className: 'rows' }, ..._rows) : el('p', { className: 'empty' }, 'No talks yet.')];
  },

  async chat() {
    const { messages: _first } = await call('GET', '/api/messages');
    const _list = el('div', { className: 'rows' });
    const _more = button('Show older', async () => {
      try {
        const { messages: _older } = await call('GET', `/api/messages?before=${_last}`);
        add(_older);
      } catch (error) {
        toast(error.message);
      }
    });
    let _last = 0;
    const add = (messages) => {
      _list.append(
        ...messages.map((message) =>
          el(
            'div',
            { className: 'row' },
            dot(message.userId),
            el('div', { className: 'text' }, el('div', { className: 'quiet' }, `${nameOf(message.userId)}, ${when(message.at)}`), message.body),
            button('Delete', () => askDelete('Delete this message?', `/api/messages/${message.id}`), 'danger'),
          ),
        ),
      );
      _last = messages.at(-1)?.id ?? _last;
      _more.hidden = messages.length < 50;
    };
    add(_first);
    return [head('Chat'), _first.length ? _list : el('p', { className: 'empty' }, 'No messages yet.'), el('p', {}, _more)];
  },

  async events() {
    const { events: _events } = await call('GET', '/api/events');
    const _add = () =>
      ask({
        title: 'New event',
        action: 'Add event',
        fields: [
          field('What is it?', { name: 'title', maxLength: 80, required: true }),
          field('Date', { name: 'date', type: 'date', required: true }),
          field('Time (optional)', { name: 'time', type: 'time' }),
          field('Place (optional)', { name: 'place', maxLength: 120 }),
        ],
        run: (values) => change(() => call('POST', '/api/events', values), 'Event added.'),
      });
    const _rows = _events.map((event) =>
      el(
        'div',
        { className: 'row' },
        el(
          'div',
          { className: 'text' },
          el('div', { className: 'name' }, event.title),
          el('div', { className: 'quiet' }, [
            new Date(`${event.date}T00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' }),
            event.time, event.place, `Added by ${nameOf(event.userId)}`,
          ].filter(Boolean).join(' · ')),
        ),
        button('Delete', () => askDelete(`Delete ${event.title}?`, `/api/events/${event.id}`), 'danger'),
      ),
    );
    return [head('Events', button('Add event', _add, '')), _rows.length ? el('div', { className: 'rows' }, ..._rows) : el('p', { className: 'empty' }, 'Nothing planned yet.')];
  },

  async photos() {
    const _view = _state.view;
    const { photos: _photos } = await call('GET', '/api/photos');
    const _figures = _photos.map((photo) => {
      const _image = el('img', { alt: photo.caption || `Photo from ${nameOf(photo.userId)}` });
      return {
        photo,
        image: _image,
        node: el(
          'figure',
          { className: 'photo' },
          _image,
          el('figcaption', {}, el('span', {}, photo.caption || ''), el('span', { className: 'quiet' }, `${nameOf(photo.userId)}, ${when(photo.at)}`),
            button('Delete', () => askDelete('Delete this photo?', `/api/photos/${photo.id}`), 'danger')),
        ),
      };
    });
    (async () => {
      for (const { photo, image } of _figures) {
        if (_view !== _state.view) return;
        const _blob = await call('GET', `/api/photos/${photo.id}/file`, null, 'blob').catch(() => null);
        if (!_blob || _view !== _state.view) continue;
        image.src = URL.createObjectURL(_blob);
        _state.urls.push(image.src);
      }
    })();
    return [head('Photos'), _figures.length ? el('div', { className: 'grid' }, ..._figures.map((one) => one.node)) : el('p', { className: 'empty' }, 'No photos yet.')];
  },

  async settings() {
    const _family = _state.family;
    const _form = el(
      'form',
      {
        className: 'panel',
        onsubmit: (event) => {
          event.preventDefault();
          change(() => call('PATCH', '/api/family', Object.fromEntries(new FormData(_form))), 'Saved.');
        },
      },
      el('div', { className: 'fields' },
        field('Family name', { name: 'name', value: _family.name, maxLength: 40, required: true }),
        field('WhatsApp group link', { name: 'whatsappLink', value: _family.whatsappLink, placeholder: 'https://chat.whatsapp.com/…' })),
      el('div', {}, el('button', {}, 'Save')),
    );
    return [
      head('Settings'),
      el(
        'div',
        { className: 'panel' },
        el('div', {}, el('div', { className: 'quiet' }, 'Invite code'), el('div', { className: 'big' }, _family.inviteCode)),
        el(
          'div',
          { className: 'acts' },
          button('Copy invite link', () => navigator.clipboard.writeText(_family.inviteLink).then(() => toast('Link copied.'), () => toast(_family.inviteLink)), ''),
          button('New code', () =>
            ask({
              title: 'Make a new invite code?',
              body: 'The old code and link stop working.',
              action: 'New code',
              run: () => change(() => call('PATCH', '/api/family', { newInviteCode: true }), 'New code ready.'),
            }),
          ),
        ),
      ),
      _form,
    ];
  },
};

async function show(tab) {
  const _view = ++_state.view;
  _state.tab = tab;
  for (const _button of document.querySelectorAll('[data-tab]')) {
    if (_button.dataset.tab === tab) _button.setAttribute('aria-current', 'page');
    else _button.removeAttribute('aria-current');
  }
  try {
    const [_mine, _all] = await Promise.all([call('GET', '/api/me'), call('GET', '/api/members')]);
    if (!_mine.me.isAdmin) {
      signedOut();
      throw new Error('This page is for admins only.');
    }
    Object.assign(_state, { me: _mine.me, family: _mine.family, members: _all.members });
    const _content = await _tabs[tab]();
    if (_view !== _state.view) return;
    _state.urls.splice(0).forEach((url) => URL.revokeObjectURL(url));
    $('family').textContent = _state.family.name;
    $('main').replaceChildren(..._content);
    $('gate').hidden = true;
    $('app').hidden = false;
  } catch (error) {
    if (_state.token && $('app').hidden) {
      $('gate').hidden = false;
    }
    toast(error.message);
  }
}

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const _error = $('login').querySelector('.error');
  const _button = $('login').querySelector('button');
  _button.disabled = true;
  _error.hidden = true;
  try {
    const { token, me } = await call('POST', '/api/login', Object.fromEntries(new FormData($('login'))));
    _state.token = token;
    if (!me.isAdmin) {
      await call('POST', '/api/logout', {}).catch(() => {});
      signedOut();
      throw new Error('This page is for admins only.');
    }
    try {
      sessionStorage.setItem('token', token);
    } catch {}
    $('login').reset();
    await show('cousins');
  } catch (error) {
    _error.textContent = error.message;
    _error.hidden = false;
  } finally {
    _button.disabled = false;
  }
});
document.querySelectorAll('[data-tab]').forEach((one) => one.addEventListener('click', () => show(one.dataset.tab)));
$('signout').addEventListener('click', async () => {
  await call('POST', '/api/logout', {}).catch(() => {});
  signedOut();
});

if (_state.token) show('cousins');
else $('gate').hidden = false;
