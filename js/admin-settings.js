(function () {
  // /admin: log in with the admin password, load current prices/links from
  // /api/site-settings, save changes back. The server does all real checks;
  // this only gives quick feedback and readable messages.
  var loginForm = document.querySelector('[data-admin-login]');
  var form = document.querySelector('[data-admin-form]');
  if (!loginForm || !form) return;

  var API = '/api/site-settings';
  var STORE_KEY = 'cc-admin-password';
  var loginStatus = loginForm.querySelector('[data-admin-login-status]');
  var status = form.querySelector('[data-admin-status]');
  var password = '';
  var loaded = null; // values as last loaded from the server ("before")

  var ERRORS = {
    unauthorized: 'Неверный пароль.',
    not_configured: 'Админка ещё не настроена на сервере. Напишите дизайнеру.',
    github_failed: 'Не удалось сохранить: сервер не ответил. Попробуйте ещё раз через минуту.',
    network: 'Нет связи с сервером. Проверьте интернет и попробуйте ещё раз.'
  };

  function remember(value) {
    try {
      if (value) sessionStorage.setItem(STORE_KEY, value);
      else sessionStorage.removeItem(STORE_KEY);
    } catch (e) { /* private mode: just ask again next time */ }
  }

  function recall() {
    try { return sessionStorage.getItem(STORE_KEY) || ''; } catch (e) { return ''; }
  }

  function setStatus(el, text, kind) {
    el.textContent = text || '';
    el.className = 'admin__status' + (kind ? ' admin__status--' + kind : '');
  }

  function request(method, body) {
    return fetch(API, {
      method: method,
      headers: { 'authorization': 'Bearer ' + password, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store'
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        return { status: res.status, data: data };
      });
    }, function () {
      return { status: 0, data: { error: 'network' } };
    });
  }

  function fill(settings) {
    loaded = settings;
    Object.keys(settings).forEach(function (key) {
      var input = form.elements[key];
      if (input) input.value = settings[key];
    });
  }

  function values() {
    var out = {};
    Array.prototype.forEach.call(form.querySelectorAll('.admin__input'), function (input) {
      out[input.name] = input.value.trim();
    });
    return out;
  }

  function showErrors(errors) {
    Array.prototype.forEach.call(form.querySelectorAll('.admin__input'), function (input) {
      var msg = (errors && errors[input.name]) || '';
      input.classList.toggle('admin__input--invalid', !!msg);
      var slot = form.querySelector('[data-error-for="' + input.name + '"]');
      if (slot) slot.textContent = msg;
    });
  }

  function login(value) {
    password = value;
    setStatus(loginStatus, 'Проверяю…');
    return request('GET').then(function (r) {
      if (r.status === 200) {
        remember(password);
        fill(r.data.settings || {});
        loginForm.hidden = true;
        form.hidden = false;
        setStatus(loginStatus, '');
        return;
      }
      remember('');
      setStatus(loginStatus, ERRORS[r.data.error] || ERRORS.github_failed, 'error');
    });
  }

  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var value = loginForm.elements.password.value;
    if (value) login(value);
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var submit = form.querySelector('.admin__submit');
    var wanted = values();
    showErrors(null);
    submit.disabled = true;
    setStatus(status, 'Сохраняю…');

    request('POST', { before: loaded, settings: wanted }).then(function (r) {
      submit.disabled = false;
      if (r.status === 200) {
        fill(r.data.settings || wanted);
        setStatus(status, r.data.changed && r.data.changed.length
          ? 'Сохранено. Сайт обновится примерно через 1–2 минуты.'
          : 'Изменений нет — всё уже так на сайте.', 'ok');
      } else if (r.status === 422) {
        showErrors(r.data.errors);
        setStatus(status, 'Проверьте поля, отмеченные красным.', 'error');
      } else if (r.status === 409) {
        fill(r.data.settings || {});
        setStatus(status, 'Кто-то только что изменил эти же поля. Форма обновлена — проверьте значения и сохраните ещё раз.', 'error');
      } else if (r.status === 401) {
        remember('');
        form.hidden = true;
        loginForm.hidden = false;
        setStatus(loginStatus, ERRORS.unauthorized, 'error');
      } else {
        setStatus(status, ERRORS[r.data.error] || ERRORS.github_failed, 'error');
      }
    });
  });

  var saved = recall();
  if (saved) login(saved);
})();
