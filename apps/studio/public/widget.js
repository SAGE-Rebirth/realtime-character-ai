/*
 * <meta-avatar>: puts a "talk to us" button on any web page. Pressing it opens the agent in a
 * panel (full screen on a phone). The agent itself runs in a frame served by the platform, so this
 * script stays tiny and the page's own code and the agent can't reach into each other.
 *
 *   <script src="https://YOUR-STUDIO/widget.js" async></script>
 *   <meta-avatar embed-key="pk_..." label="Talk to us"></meta-avatar>
 *
 * Attributes: embed-key (needed), label, color (#rrggbb), position ("right" or "left"),
 * mode ("button" or "inline"), user-token (a visitor token from your server), width, height.
 */
(function () {
  if (typeof customElements === "undefined" || customElements.get("meta-avatar")) return;
  var script = document.currentScript;
  var base = script && script.src ? new URL(script.src).origin : "";
  var COLOR = /^#[0-9a-f]{6}$/i;
  var KEY = /^pk_[a-f0-9]+$/;

  function ink(hex) {
    var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? "#1d1a14" : "#ffffff";
  }

  class MetaAvatar extends HTMLElement {
    static get observedAttributes() {
      return ["embed-key", "label", "color", "position", "mode", "user-token", "width", "height"];
    }

    constructor() {
      super();
      this.attachShadow({ mode: "open" });
      this._open = false;
      this._onKey = (e) => {
        if (e.key === "Escape" && this._open) this.close();
      };
    }

    connectedCallback() {
      this._render();
      document.addEventListener("keydown", this._onKey);
    }

    disconnectedCallback() {
      document.removeEventListener("keydown", this._onKey);
    }

    attributeChangedCallback() {
      if (this.isConnected) this._render();
    }

    /** Address of the agent's frame. Options go after "#", so they are not sent to any server. */
    _src() {
      var key = this.getAttribute("embed-key") || "";
      if (!KEY.test(key)) return null;
      var options = new URLSearchParams();
      var color = this.getAttribute("color") || "";
      var token = this.getAttribute("user-token") || "";
      if (COLOR.test(color)) options.set("accent", color);
      if (token) options.set("token", token);
      var hash = options.toString();
      return (this.getAttribute("src-base") || base) + "/e/" + key + (hash ? "#" + hash : "");
    }

    _frame() {
      var frame = document.createElement("iframe");
      frame.src = this._src();
      frame.title = this.getAttribute("label") || "Talk to our assistant";
      frame.allow = "microphone; camera; display-capture; autoplay";
      return frame;
    }

    open() {
      if (this._open || this.getAttribute("mode") === "inline") return;
      this._open = true;
      var panel = this.shadowRoot.querySelector(".panel");
      // The agent is only loaded once someone asks for it.
      if (!panel.querySelector("iframe")) panel.appendChild(this._frame());
      panel.hidden = false;
      this.shadowRoot.querySelector(".launch").setAttribute("aria-expanded", "true");
      this.shadowRoot.querySelector(".close").focus();
      this.dispatchEvent(new CustomEvent("open"));
    }

    close() {
      if (!this._open) return;
      this._open = false;
      var panel = this.shadowRoot.querySelector(".panel");
      panel.hidden = true;
      // Removing the frame hangs up: the microphone must never stay on behind a closed panel.
      var frame = panel.querySelector("iframe");
      if (frame) frame.remove();
      var launch = this.shadowRoot.querySelector(".launch");
      launch.setAttribute("aria-expanded", "false");
      launch.focus();
      this.dispatchEvent(new CustomEvent("close"));
    }

    _render() {
      var root = this.shadowRoot;
      var src = this._src();
      var color = COLOR.test(this.getAttribute("color") || "") ? this.getAttribute("color") : "#0e7c66";
      var left = this.getAttribute("position") === "left";
      var inline = this.getAttribute("mode") === "inline";
      var width = parseInt(this.getAttribute("width"), 10) || 380;
      var height = parseInt(this.getAttribute("height"), 10) || 600;
      this._open = false;
      root.textContent = "";
      if (!src) return; // no usable key: show nothing rather than a broken button

      var style = document.createElement("style");
      style.textContent =
        ":host{all:initial}" +
        "iframe{width:100%;height:100%;border:0;display:block;background:#171a23}" +
        ".inline{width:" + width + "px;max-width:100%;height:" + height + "px;border-radius:16px;overflow:hidden}" +
        ".launch{position:fixed;bottom:20px;" + (left ? "left" : "right") + ":20px;z-index:2147483000;" +
        "display:inline-flex;align-items:center;gap:8px;padding:12px 18px;border:0;border-radius:999px;" +
        "background:" + color + ";color:" + ink(color) + ";font:600 15px/1 system-ui,-apple-system,'Segoe UI',sans-serif;" +
        "cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.25)}" +
        ".launch:focus-visible,.close:focus-visible{outline:3px solid " + color + ";outline-offset:3px}" +
        ".launch[aria-expanded=true]{display:none}" +
        ".panel{position:fixed;bottom:20px;" + (left ? "left" : "right") + ":20px;z-index:2147483001;" +
        "width:" + width + "px;height:min(" + height + "px,calc(100dvh - 40px));border-radius:16px;overflow:hidden;" +
        "box-shadow:0 12px 40px rgba(0,0,0,.35);background:#171a23}" +
        ".panel[hidden]{display:none}" +
        ".close{position:absolute;top:8px;right:8px;z-index:1;width:32px;height:32px;border:0;border-radius:50%;" +
        "background:rgba(0,0,0,.45);color:#fff;font:20px/1 system-ui,sans-serif;cursor:pointer}" +
        "@media (max-width:520px){.panel{inset:0;width:auto;height:auto;border-radius:0}}";
      root.appendChild(style);

      if (inline) {
        var box = document.createElement("div");
        box.className = "inline";
        box.appendChild(this._frame());
        root.appendChild(box);
        return;
      }

      var launch = document.createElement("button");
      launch.className = "launch";
      launch.type = "button";
      launch.setAttribute("aria-expanded", "false");
      launch.textContent = this.getAttribute("label") || "Talk to us";
      launch.addEventListener("click", () => this.open());

      var panel = document.createElement("div");
      panel.className = "panel";
      panel.hidden = true;
      panel.setAttribute("role", "dialog");
      panel.setAttribute("aria-label", this.getAttribute("label") || "Talk to our assistant");
      var close = document.createElement("button");
      close.className = "close";
      close.type = "button";
      close.setAttribute("aria-label", "Close");
      close.textContent = "×";
      close.addEventListener("click", () => this.close());
      panel.appendChild(close);

      root.appendChild(launch);
      root.appendChild(panel);
    }
  }

  customElements.define("meta-avatar", MetaAvatar);
})();
