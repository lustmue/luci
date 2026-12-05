'use strict';
'require view';
'require fs';
'require ui';
'require dom';
'require rpc';
'require form';
'require uci';
'require tools.widgets as widgets';

var callListUsers = rpc.declare({
	object: 'luci.ksmbd',
	method: 'listUsers',
	expect: { users: [] }
});

var callSetUser = rpc.declare({
	object: 'luci.ksmbd',
	method: 'setUser',
	params: [ 'username', 'password' ]
});

var callDeleteUser = rpc.declare({
	object: 'luci.ksmbd',
	method: 'deleteUser',
	params: [ 'username' ]
});

var ksmbdUsersPromise = null;

function getKsmbdUsers(reload) {
	if (!ksmbdUsersPromise || reload)
		ksmbdUsersPromise = L.resolveDefault(callListUsers(), []);

	return ksmbdUsersPromise;
}

function isValidUsername(u) {
	return typeof u === 'string' && /^[^\x00-\x20:\x7f-][^\x00-\x20:\x7f]{0,46}$/.test(u);
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.stat('/sbin/block'), null),
			L.resolveDefault(fs.stat('/etc/config/fstab'), null),
			L.resolveDefault(fs.exec('/usr/sbin/ksmbd.mountd', ['-V']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/version : (\S+)/))[1] }),
			L.resolveDefault(fs.exec('/sbin/modinfo', ['ksmbd']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/vermagic:\t(\S+)/))[1] }),
			getKsmbdUsers(true)
		]);
	},

	buildUsersData: function(users) {
		return { user: (users || []).map(u => ({ '.name': u, username: u })) };
	},

	getShareUsersList: function(sec) {
		var sid = sec['.name'];
		var raw = (this.shareUsers && sid in this.shareUsers) ? this.shareUsers[sid] : sec.users;
		return L.toArray(raw).join(' ').split(/[\s,]+/).filter(Boolean);
	},

	getUserShares: function(username) {
		var shares = [];

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			if (this.getShareUsersList(sec).indexOf(username) !== -1) {
				var sid = sec['.name'];
				var nameEl = this.nameOption && this.nameOption.getUIElement(sid);
				shares.push((nameEl && nameEl.getValue()) || sec.name || sid);
			}
		}, this));

		return shares;
	},

	refreshUserGridUsage: function() {
		if (!this.usersNode || !this.usersMap)
			return;

		this.usersNode.querySelectorAll('tr[data-sid]').forEach(L.bind(function(tr) {
			var sid = tr.getAttribute('data-sid');
			var username = this.usersMap.data.get('user', sid, 'username');
			var shares = username ? this.getUserShares(username) : [];
			var sharesCell = tr.querySelector('[data-name="_shares"]');
			var delBtn = tr.querySelector('.cbi-button-remove');

			if (sharesCell)
				sharesCell.textContent = shares.length ? shares.join(', ') : _('None');

			if (delBtn) {
				delBtn.disabled = !!shares.length;
				delBtn.title = shares.length ? _('Remove user from shares before deleting') : '';
			}
		}, this));
	},

	syncUsersFromShares: function() {
		if (!this.usersMap)
			return;

		var added = false;
		var effective = this.getEffectiveUsers();
		var base = (this.usersOption && this.usersOption.baseChoices) || [];

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			this.getShareUsersList(sec).forEach(L.bind(function(u) {
				if (base.indexOf(u) === -1 && effective.indexOf(u) === -1 && isValidUsername(u)) {
					var newSid = this.usersMap.data.add('user', 'user');
					this.usersMap.data.set('user', newSid, 'username', u);
					effective.push(u);
					added = true;
				}
			}, this));
		}, this));

		if (added)
			this.rerenderUsersMap();
		else
			this.refreshUserGridUsage();
	},

	getEffectiveUsers: function() {
		return this.usersMap
			? this.usersMap.data.sections('user').map(s => s.username).filter(Boolean)
			: (this.dbUsers || []);
	},

	syncDropdowns: function() {
		if (!this.usersOption)
			return;

		var choices = (this.usersOption.baseChoices || []).slice();
		this.getEffectiveUsers().forEach(function(u) {
			if (choices.indexOf(u) === -1)
				choices.push(u);
		});

		this.usersOption.keylist = choices.slice();
		this.usersOption.vallist = choices.slice();

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			var dd = this.usersOption.getUIElement(sec['.name']);
			if (dd) {
				dd.clearChoices(false);
				dd.addChoices(choices, {});
			}
		}, this));
	},

	createUsersGrid: function(data) {
		var self = this;
		var um = new form.JSONMap(data || this.buildUsersData(this.dbUsers));
		var modalAddSid = null;
		var modalPwdSid = null;
		var pwdInput, confirmInput;

		var us = um.section(form.GridSection, 'user');
		us.anonymous = true;
		us.addremove = true;
		us.sortable = true;
		us.addbtntitle = _('Add User');
		us.modaltitle = function(section_id) {
			var username = um.data.get('user', section_id, 'username');
			return username ? _('Change Password: %s').format(username) : _('Add User');
		};

		us.renderRowActions = function(section_id) {
			var td = form.GridSection.prototype.renderRowActions.apply(this, arguments);
			var username = um.data.get('user', section_id, 'username');
			var shares = username ? self.getUserShares(username) : [];
			var delBtn = td.querySelector('.cbi-button-remove');

			if (delBtn && shares.length) {
				delBtn.disabled = true;
				delBtn.title = _('Remove user from shares before deleting');
			}
			return td;
		};

		us.handleRemove = function(section_id) {
			um.data.remove('user', section_id);
			return self.rerenderUsersMap();
		};

		var uListOpt = us.option(form.DummyValue, '_username', _('Username'));
		uListOpt.modalonly = false;
		uListOpt.cfgvalue = function(section_id) {
			return um.data.get('user', section_id, 'username') || '';
		};

		var uOpt = us.option(form.Value, 'username', _('Username'));
		uOpt.modalonly = true;
		uOpt.rmempty = false;
		uOpt.maxlength = 47;
		uOpt.renderWidget = function(section_id) {
			if (um.data.get('user', section_id, 'username')) {
				modalAddSid = null;
				return form.DummyValue.prototype.renderWidget.apply(this, arguments);
			}
			modalAddSid = section_id;
			return form.Value.prototype.renderWidget.apply(this, arguments);
		};
		uOpt.parse = function(section_id) {
			if (section_id !== modalAddSid)
				return Promise.resolve();

			return Promise.resolve(form.Value.prototype.parse.apply(this, arguments)).then(function() {
				self.syncDropdowns();
			});
		};
		uOpt.validate = function(section_id, value) {
			if (section_id !== modalAddSid)
				return true;
			if (!isValidUsername(value))
				return _('Username must be 1–47 characters without spaces, colons, or a leading dash.');
			var dup = um.data.sections('user').some(sec => sec['.name'] !== section_id && sec.username === value);
			return dup ? _('User already exists.') : true;
		};

		var usedOpt = us.option(form.DummyValue, '_shares', _('Used in shares'));
		usedOpt.modalonly = false;
		usedOpt.cfgvalue = function(section_id) {
			var username = um.data.get('user', section_id, 'username');
			var shares = username ? self.getUserShares(username) : [];
			return shares.length ? shares.join(', ') : _('None');
		};

		var renderPasswordInput = function(opt, args) {
			var node = form.Value.prototype.renderWidget.apply(opt, args);
			var input = node.querySelector('input');
			if (input)
				input.setAttribute('autocomplete', 'new-password');
			return { node: node, input: input };
		};

		var pwdOpt = us.option(form.Value, 'password', _('Password'));
		pwdOpt.password = true;
		pwdOpt.modalonly = true;
		pwdOpt.rmempty = false;
		pwdOpt.maxlength = 128;
		pwdOpt.cfgvalue = () => '';
		pwdOpt.renderWidget = function(section_id) {
			var res = renderPasswordInput(this, arguments);
			modalPwdSid = section_id;
			pwdInput = res.input;
			confirmOpt.rmempty = false;

			if (pwdInput) {
				new MutationObserver(function() {
					var revealed = (pwdInput.type !== 'password');
					var confirmRow = confirmInput && confirmInput.closest('.cbi-value');

					confirmOpt.rmempty = revealed;
					if (confirmRow)
						confirmRow.style.display = revealed ? 'none' : '';
					if (revealed && confirmInput) {
						confirmInput.value = '';
						confirmInput.dispatchEvent(new Event('blur'));
					}
				}).observe(pwdInput, { attributes: true, attributeFilter: [ 'type' ] });
			}

			return res.node;
		};
		pwdOpt.parse = function(section_id) {
			return (section_id === modalPwdSid)
				? form.Value.prototype.parse.apply(this, arguments)
				: Promise.resolve();
		};
		pwdOpt.validate = function(section_id, value) {
			if (section_id !== modalPwdSid)
				return true;
			return form.Value.prototype.validate.apply(this, arguments);
		};

		var confirmOpt = us.option(form.Value, 'confirm', _('Confirm password'));
		confirmOpt.password = true;
		confirmOpt.modalonly = true;
		confirmOpt.rmempty = false;
		confirmOpt.maxlength = 128;
		confirmOpt.cfgvalue = () => '';
		confirmOpt.renderWidget = function() {
			var res = renderPasswordInput(this, arguments);
			confirmInput = res.input;
			return res.node;
		};
		confirmOpt.parse = function() {
			return Promise.resolve();
		};
		confirmOpt.validate = function(section_id, value) {
			if (section_id !== modalPwdSid || confirmOpt.rmempty)
				return true;
			return (value === (pwdInput ? pwdInput.value : '')) ? true : _('Passwords do not match.');
		};

		this.usersMap = um;
		return um;
	},

	rerenderUsersMap: function(data) {
		if (!this.usersContainer)
			return Promise.resolve();

		var mapData = data || (this.usersMap
			? { user: this.usersMap.data.sections('user') }
			: this.buildUsersData(this.dbUsers));
		this.createUsersGrid(mapData);

		return this.usersMap.render().then(L.bind(function(node) {
			dom.content(this.usersContainer, node);
			this.usersNode = node;
			this.syncDropdowns();
		}, this));
	},

	hasPendingUserChanges: function() {
		if (!this.usersMap)
			return false;

		var sections = this.usersMap.data.sections('user');
		var currentNames = sections.map(function(sec) { return sec.username; });

		if (this.dbUsers.some(function(u) { return currentNames.indexOf(u) === -1; }))
			return true;

		return sections.some(function(sec) {
			return sec.username && (sec['.name'] !== sec.username || !!sec.password);
		});
	},

	saveUsers: function() {
		this.shareUsers = {};

		if (!this.usersMap)
			return Promise.resolve();

		var sections = this.usersMap.data.sections('user');
		var currentNames = sections.map(function(sec) { return sec.username; });
		var ops = [];

		this.dbUsers.forEach(function(oldUser) {
			if (currentNames.indexOf(oldUser) === -1)
				ops.push(callDeleteUser(oldUser));
		});

		sections.forEach(L.bind(function(sec) {
			if (!sec.username)
				return;
			var isNew = (sec['.name'] !== sec.username);
			if (isNew || sec.password)
				ops.push(callSetUser(sec.username, sec.password || ''));
		}, this));

		if (!ops.length)
			return Promise.resolve();

		return Promise.all(ops).then(L.bind(function(results) {
			for (var i = 0; i < results.length; i++) {
				if (results[i] && results[i].error)
					throw new Error(results[i].error);
			}
			return getKsmbdUsers(true).then(L.bind(function(users) {
				this.dbUsers = users;
				return this.rerenderUsersMap(this.buildUsersData(users));
			}, this));
		}, this));
	},

	handleSave: function(ev) {
		return this.super('handleSave', arguments).then(L.bind(this.saveUsers, this));
	},

	handleSaveApply: function(ev, mode) {
		var userChanged = this.hasPendingUserChanges();

		return this.handleSave(ev).then(function() {
			return uci.changes().then(function(changes) {
				if (changes && Object.keys(changes).length)
					return ui.changes.apply(mode == '0');

				if (userChanged)
					ui.addNotification(null, E('p', _('Configuration has been applied.')), 'info');
				else
					return ui.changes.apply(mode == '0');
			});
		});
	},

	handleReset: function(ev) {
		this.shareUsers = {};
		this.usersMap = null;

		return this.super('handleReset', arguments).then(L.bind(function() {
			this.syncDropdowns();
		}, this));
	},

	render: function(stats) {
		var m, s, o, v, v2;
		v = '?';
		v2 = '?';

		this.dbUsers = stats[4] || [];
		this.shareUsers = {};
		this.createUsersGrid();

		m = new form.Map('ksmbd', _('Network Shares'));

		if (stats[2])
			v = stats[2].trim();
		if (stats[3])
			v2 = stats[3].trim();
		if (v != v2)
			v = v + '/' + v2;
		s = m.section(form.TypedSection, 'globals', 'Ksmbd/Kmod Version ' + v);
		s.anonymous = true;

		s.tab('general',  _('General Settings'));
		s.tab('users',    _('Users'),
			_('Manage users and passwords stored in /etc/ksmbd/ksmbdpwd.db. Users assigned to a share cannot be deleted until removed from that share.'));
		s.tab('template', _('Edit Template'), _('Edit the template that is used for generating the ksmbd configuration.'));

		o = s.taboption('general', widgets.NetworkSelect, 'interface', _('Interface'),
			_('Listen only on the given interface or, if unspecified, on lan'));
		o.multiple = true;
		o.cfgvalue = (section_id => L.toArray(uci.get('ksmbd', section_id, 'interface')));
		o.write = function(section_id, formvalue) {
			var cfgvalue = this.cfgvalue(section_id),
			    oldNetworks = L.toArray(cfgvalue),
			    newNetworks = L.toArray(formvalue);
			oldNetworks.sort();
			newNetworks.sort();
			if (oldNetworks.join(' ') == newNetworks.join(' '))
				return;
			return uci.set('ksmbd', section_id, 'interface', newNetworks.join(' '));
		};

		o = s.taboption('general', form.Value, 'workgroup', _('Workgroup'));
		o.placeholder = 'WORKGROUP';

		o = s.taboption('general', form.Value, 'description', _('Description'));
		o.placeholder = 'Ksmbd on OpenWrt';

		o = s.taboption('general', form.Flag, 'allow_guest_ipc', _('Allow guest on IPC$.'),
			_('Add optional guest access to IPC$ share, disabled by default'));

		o = s.taboption('general', form.Flag, 'allow_legacy_protocols', _('Allow legacy (insecure) protocols/authentication.'),
			_('Allow legacy smb(v1)/Lanman connections, needed for older devices without smb(v2.1/3) support.'));

		o = s.taboption('users', form.DummyValue, '_users');
		o.renderWidget = L.bind(function() {
			this.usersContainer = E('div', {});
			this.rerenderUsersMap();
			return this.usersContainer;
		}, this);

		o = s.taboption('template', form.TextValue, '_tmpl',
			null,
			_("This is the content of the file '/etc/ksmbd/ksmbd.conf.template' from which your ksmbd configuration will be generated. \
			Values enclosed by pipe symbols ('|') should not be changed. They get their values from the 'General Settings' tab."));
		o.rows = 20;
		o.cfgvalue = function(section_id) {
			return fs.trimmed('/etc/ksmbd/ksmbd.conf.template');
		};
		o.write = function(section_id, formvalue) {
			return fs.write('/etc/ksmbd/ksmbd.conf.template', formvalue.trim().replace(/\r\n/g, '\n') + '\n');
		};

		s = m.section(form.TableSection, 'share', _('Shared Directories'),
			_('Please add directories to share. Each directory refers to a folder on a mounted device.'));
		s.anonymous = true;
		s.addremove = true;
		s.handleRemove = L.bind(function(section_id) {
			return Promise.resolve(
				form.TableSection.prototype.handleRemove.apply(this.shareSection, arguments)
			).then(L.bind(function() {
				delete this.shareUsers[section_id];
				this.refreshUserGridUsage();
			}, this));
		}, this);
		this.shareSection = s;

		o = s.option(form.Value, 'name', _('Name'));
		o.onchange = L.bind(function() {
			this.refreshUserGridUsage();
		}, this);
		this.nameOption = o;

		o = s.option(widgets.FolderSelect, 'path', _('Path'));
		o.rootPath = '/mnt';
		if (stats[0] && stats[1]) {
			o.titleref = L.url('admin', 'system', 'mounts');
		}

		o = s.option(form.Flag, 'browseable', _('Browse-able'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';

		o = s.option(form.Flag, 'read_only', _('Read-only'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no';
		o.rmempty = false;

		s.option(form.Flag, 'force_root', _('Force Root'));

		o = s.option(widgets.UserSelect, 'users', _('Allowed users'));
		o.titleref = '#users';
		o.create = true;
		o.groups = [ '@', '+' ];
		o.multiple = true;
		o.delimiter = ',';
		o.rmempty = true;
		o.load = function(section_id) {
			return Promise.all([
				widgets.UserSelect.prototype.load.call(this, section_id),
				getKsmbdUsers()
			]).then(L.bind(function(res) {
				var ksmbdUsers = res[1];

				this.baseChoices = (this.keylist || []).filter(function(u) {
					return ksmbdUsers.indexOf(u) === -1;
				});

				for (var i = 0; i < ksmbdUsers.length; i++) {
					if (!this.keylist || this.keylist.indexOf(ksmbdUsers[i]) === -1)
						this.value(ksmbdUsers[i]);
				}

				return res[0];
			}, this));
		};
		o.onchange = L.bind(function(ev, section_id, value) {
			this.shareUsers = this.shareUsers || {};
			this.shareUsers[section_id] = value;
			this.syncUsersFromShares();
		}, this);
		this.usersOption = o;

		o = s.option(form.Flag, 'guest_ok', _('Allow guests'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';
		o.rmempty = false;

		o = s.option(form.Flag, 'inherit_owner', _('Inherit owner'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no';

		o = s.option(form.Flag, 'hide_dot_files', _('Hide dot files'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';

		o = s.option(form.Value, 'create_mask', _('Create mask'));
		o.maxlength = 4;
		o.default = '0666';
		o.placeholder = '0666';
		o.rmempty = false;

		o = s.option(form.Value, 'dir_mask', _('Directory mask'));
		o.maxlength = 4;
		o.default = '0777';
		o.placeholder = '0777';
		o.rmempty = false;

		return m.render().then(function(mapNode) {
			var usersLink = mapNode.querySelector('a[href="#users"]');
			if (usersLink) {
				usersLink.addEventListener('click', function(ev) {
					var tabLink = mapNode.querySelector('.cbi-tabmenu > li[data-tab="users"] > a');
					if (tabLink) {
						ev.preventDefault();
						tabLink.click();
						tabLink.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
					}
				});
			}
			return mapNode;
		});
	}
});

