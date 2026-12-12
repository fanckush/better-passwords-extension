// The /strongbox page: the same demo as the main page, in its browser window, with logins from
// Strongbox and Apple Passwords side by side.
(() => {
  Kit.demo(document.getElementById("demo"), { switchable: true, providers: ["strongbox", "apple"] });
})();
