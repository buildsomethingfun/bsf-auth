/**
 * BSF Auth SDK — injected as <script> into every deployed app.
 * Provides window.bsf.auth for Solana wallet authentication.
 * Works with Android WebView bridge (BSFWallet) or shows fallback.
 */

export const BSF_AUTH_SDK = `
(function() {
  'use strict';

  // --- Bridge layer ---
  const pendingCallbacks = new Map();
  let callbackCounter = 0;

  window.__bsfBridge = window.__bsfBridge || {};
  window.__bsfBridge._resolveBase64 = function(id, b64) {
    const json = atob(b64);
    const data = JSON.parse(json);
    const cb = pendingCallbacks.get(id);
    if (cb) {
      cb.resolve(data);
      pendingCallbacks.delete(id);
    }
  };

  function bridgeCall(method, args) {
    return new Promise(function(resolve, reject) {
      if (!window.BSFWallet || typeof window.BSFWallet[method] !== 'function') {
        reject(new Error('BSFWallet bridge not available. Open this app in the BSF app.'));
        return;
      }
      var id = 'bsf-' + (++callbackCounter) + '-' + Date.now();
      var timeout = setTimeout(function() {
        pendingCallbacks.delete(id);
        reject(new Error('Bridge timeout'));
      }, 30000);
      pendingCallbacks.set(id, {
        resolve: function(data) { clearTimeout(timeout); resolve(data); },
        reject: function(err) { clearTimeout(timeout); reject(err); }
      });
      window.BSFWallet[method].apply(window.BSFWallet, [id].concat(args || []));
    });
  }

  // --- State ---
  var _token = localStorage.getItem('bsf_auth_token');
  var _publicKey = localStorage.getItem('bsf_auth_pubkey');
  var _listeners = [];

  function notifyChange() {
    var user = _publicKey ? { publicKey: _publicKey } : null;
    _listeners.forEach(function(cb) { try { cb(user); } catch(e) { console.error(e); } });
  }

  // --- Request-safe fetch wrapper ---
  var _origFetch = window.fetch;
  window.fetch = function(input, init) {
    var req = input instanceof Request ? input : new Request(input, init);
    try {
      var u = new URL(req.url, location.origin);
      if (u.origin === location.origin && u.pathname.startsWith('/api/') && _token) {
        var h = new Headers(req.headers);
        h.set('Authorization', 'Bearer ' + _token);
        return _origFetch(new Request(req, { headers: h }));
      }
    } catch(e) {}
    return _origFetch(input, init);
  };

  // --- Public API ---
  window.bsf = window.bsf || {};
  window.bsf.auth = {
    get isConnected() { return !!_publicKey; },
    get publicKey() { return _publicKey; },

    connect: function() {
      return bridgeCall('connectAsync', []).then(function(result) {
        _publicKey = result.publicKey;
        localStorage.setItem('bsf_auth_pubkey', _publicKey);
        notifyChange();
        return { publicKey: _publicKey };
      });
    },

    signIn: function() {
      // Step 1: Get nonce
      return _origFetch('/api/auth/nonce').then(function(r) { return r.json(); })
        .then(function(nonceData) {
          var nonce = nonceData.nonce;
          var domain = location.host;
          var origin = location.origin;
          var now = new Date();
          var expires = new Date(now.getTime() + 10 * 60 * 1000);
          var address = _publicKey;

          // If not connected yet, connect first
          var connectPromise = address
            ? Promise.resolve({ publicKey: address })
            : bridgeCall('connectAsync', []);

          return connectPromise.then(function(conn) {
            address = conn.publicKey;
            _publicKey = address;
            localStorage.setItem('bsf_auth_pubkey', _publicKey);

            // Step 2: Build SIWS message
            var message = domain + ' wants you to sign in with your Solana account:\\n'
              + address + '\\n\\n'
              + 'Sign in\\n\\n'
              + 'URI: ' + origin + '\\n'
              + 'Version: 1\\n'
              + 'Nonce: ' + nonce + '\\n'
              + 'Issued At: ' + now.toISOString() + '\\n'
              + 'Expiration Time: ' + expires.toISOString();

            // Step 3: Sign via bridge
            var msgBase64 = btoa(message);
            return bridgeCall('signMessageAsync', [msgBase64]).then(function(sigResult) {
              // Step 4: Verify on server
              return _origFetch('/api/auth/verify', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  message: message,
                  signature: sigResult.signature,
                  publicKey: address
                })
              }).then(function(r) { return r.json(); });
            });
          });
        })
        .then(function(authResult) {
          if (authResult.error) throw new Error(authResult.error);
          _token = authResult.token;
          _publicKey = authResult.publicKey;
          localStorage.setItem('bsf_auth_token', _token);
          localStorage.setItem('bsf_auth_pubkey', _publicKey);
          notifyChange();
          return { token: _token, publicKey: _publicKey };
        });
    },

    getUser: function() {
      if (!_token) return Promise.resolve(null);
      return _origFetch('/api/auth/me', {
        headers: { 'Authorization': 'Bearer ' + _token }
      }).then(function(r) {
        if (!r.ok) {
          _token = null;
          _publicKey = null;
          localStorage.removeItem('bsf_auth_token');
          localStorage.removeItem('bsf_auth_pubkey');
          notifyChange();
          return null;
        }
        return r.json();
      }).then(function(data) {
        if (data && data.publicKey) return { publicKey: data.publicKey };
        return null;
      });
    },

    disconnect: function() {
      var logoutPromise = _token
        ? _origFetch('/api/auth/logout', {
            method: 'POST',
            headers: { 'Authorization': 'Bearer ' + _token }
          })
        : Promise.resolve();
      return logoutPromise.then(function() {
        return bridgeCall('disconnectAsync', []).catch(function() {});
      }).then(function() {
        _token = null;
        _publicKey = null;
        localStorage.removeItem('bsf_auth_token');
        localStorage.removeItem('bsf_auth_pubkey');
        notifyChange();
      });
    },

    onAuthChange: function(cb) {
      _listeners.push(cb);
      return function() {
        _listeners = _listeners.filter(function(l) { return l !== cb; });
      };
    }
  };

  // Auto-check session on load
  if (_token) {
    bsf.auth.getUser().catch(function() {});
  }
})();
`;
