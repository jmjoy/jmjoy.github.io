(function () {
  "use strict";

  var PAGEFIND_SCRIPT = "/pagefind/pagefind.js";
  var PAGE_SIZE = 10;

  var pagefind = null;
  var pagefindPromise = null;
  var currentResults = [];
  var currentQuery = "";
  var currentPage = 1;
  var searchToken = 0;
  var renderToken = 0;
  var inputTimer = null;
  var isOpen = false;
  var els = {};

  function loadPagefind() {
    if (pagefind) {
      return Promise.resolve(pagefind);
    }
    if (!pagefindPromise) {
      pagefindPromise = import(PAGEFIND_SCRIPT)
        .then(function (mod) {
          pagefind = mod;
          return mod.init ? mod.init().then(function () { return mod; }) : mod;
        })
        .catch(function (error) {
          pagefindPromise = null;
          throw error;
        });
    }
    return pagefindPromise;
  }

  function cleanTitle(title) {
    if (!title) {
      return "";
    }
    return title.replace(/\s*\|\s*jmjoy\s*$/i, "");
  }

  function setHint() {
    els.stats.textContent = "输入关键词搜索文章";
    els.hits.innerHTML = "";
    els.pagination.innerHTML = "";
  }

  function onPopupKeydown(event) {
    if (!isOpen) {
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
      return;
    }
    if (event.key !== "Tab") {
      return;
    }
    var focusables = els.popup.querySelectorAll(
      'input, [href], button, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusables.length) {
      return;
    }
    var first = focusables[0];
    var last = focusables[focusables.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function onGlobalKeydown(event) {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      if (isOpen) {
        closeSearch();
      } else {
        openSearch();
      }
      return;
    }
    if (
      event.key === "/" &&
      !isOpen &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.altKey
    ) {
      var target = event.target;
      var tag = target && target.tagName ? target.tagName.toLowerCase() : "";
      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        (target && target.isContentEditable)
      ) {
        return;
      }
      event.preventDefault();
      openSearch();
    }
  }

  function openSearch() {
    if (!els.popup || isOpen) {
      return;
    }
    isOpen = true;
    var scrollWidth = window.innerWidth - document.documentElement.offsetWidth;
    var container = document.getElementById("container");
    var nav = document.getElementById("header-nav");
    if (container) {
      container.style.marginRight = scrollWidth + "px";
    }
    if (nav) {
      nav.style.marginRight = scrollWidth + "px";
    }
    els.popup.classList.add("show");
    els.mask.classList.remove("hide");
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onPopupKeydown);
    setTimeout(function () {
      els.input.focus();
      els.input.select();
    }, 100);
    loadPagefind().catch(function () {});
  }

  function closeSearch() {
    if (!els.popup || !isOpen) {
      return;
    }
    isOpen = false;
    els.popup.classList.remove("show");
    els.mask.classList.add("hide");
    document.body.style.overflow = "";
    var container = document.getElementById("container");
    var nav = document.getElementById("header-nav");
    if (container) {
      container.style.marginRight = "";
    }
    if (nav) {
      nav.style.marginRight = "";
    }
    document.removeEventListener("keydown", onPopupKeydown);
    if (els.trigger) {
      els.trigger.focus();
    }
  }

  function onInput() {
    var query = els.input.value.trim();
    clearTimeout(inputTimer);
    if (!query) {
      searchToken++;
      renderToken++;
      currentResults = [];
      currentQuery = "";
      currentPage = 1;
      setHint();
      return;
    }
    if (pagefind) {
      pagefind.preload(query).catch(function () {});
    }
    inputTimer = setTimeout(function () {
      performSearch(query);
    }, 250);
  }

  function performSearch(query) {
    var token = ++searchToken;
    currentQuery = query;
    currentPage = 1;
    els.stats.textContent = "搜索中...";
    els.hits.innerHTML = "";
    els.pagination.innerHTML = "";
    loadPagefind()
      .then(function (pf) {
        if (token !== searchToken) {
          return null;
        }
        return pf.search(query);
      })
      .then(function (search) {
        if (!search || token !== searchToken) {
          return;
        }
        currentResults = search.results || [];
        renderPage(1, token);
      })
      .catch(function (error) {
        if (token !== searchToken) {
          return;
        }
        console.error("Pagefind search failed:", error);
        currentResults = [];
        els.stats.textContent = "";
        els.hits.innerHTML = "";
        var empty = document.createElement("div");
        empty.id = "reimu-hits-empty";
        empty.textContent = "搜索索引加载失败，请确认已运行 Pagefind 构建搜索索引";
        els.hits.appendChild(empty);
        els.pagination.innerHTML = "";
      });
  }

  function renderPage(page, token) {
    var renderId = ++renderToken;
    if (token === undefined) {
      token = searchToken;
    }
    var total = currentResults.length;
    if (!total) {
      els.stats.textContent = "";
      els.hits.innerHTML = "";
      var empty = document.createElement("div");
      empty.id = "reimu-hits-empty";
      empty.textContent = "没有找到与 “" + currentQuery + "” 相关的内容";
      els.hits.appendChild(empty);
      els.pagination.innerHTML = "";
      return;
    }
    var totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    currentPage = Math.min(Math.max(1, page), totalPages);
    var slice = currentResults.slice(
      (currentPage - 1) * PAGE_SIZE,
      currentPage * PAGE_SIZE,
    );
    Promise.all(
      slice.map(function (result) {
        return result.data();
      }),
    )
      .then(function (dataList) {
        if (renderId !== renderToken || token !== searchToken) {
          return;
        }
        renderResults(dataList, total);
        renderPagination(totalPages);
      })
      .catch(function (error) {
        if (renderId !== renderToken || token !== searchToken) {
          return;
        }
        console.error("Pagefind result loading failed:", error);
        els.stats.textContent = "";
        els.hits.innerHTML = "";
        var empty = document.createElement("div");
        empty.id = "reimu-hits-empty";
        empty.textContent = "搜索结果加载失败";
        els.hits.appendChild(empty);
        els.pagination.innerHTML = "";
      });
  }

  function renderResults(dataList, total) {
    els.stats.innerHTML = "";
    var row = document.createElement("div");
    row.className = "pf-stats-row";
    var statsText = document.createElement("span");
    statsText.textContent = "找到 " + total + " 条结果";
    row.appendChild(statsText);
    var powered = document.createElement("span");
    powered.className = "pf-powered";
    var link = document.createElement("a");
    link.href = "https://pagefind.app/";
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = "Powered by Pagefind";
    powered.appendChild(link);
    row.appendChild(powered);
    els.stats.appendChild(row);
    var hr = document.createElement("hr");
    els.stats.appendChild(hr);

    els.hits.innerHTML = "";
    dataList.forEach(function (data) {
      var title = cleanTitle(data.meta && data.meta.title) || data.url;
      var item = document.createElement("div");
      item.className = "pf-hit-item";
      var anchor = document.createElement("a");
      anchor.href = data.url;
      anchor.className = "pf-hit-link";
      anchor.title = title;
      var titleEl = document.createElement("div");
      titleEl.className = "pf-hit-title";
      titleEl.textContent = title;
      anchor.appendChild(titleEl);
      if (data.excerpt) {
        var excerpt = document.createElement("div");
        excerpt.className = "pf-hit-excerpt";
        // Pagefind escapes excerpts and only adds <mark> tags.
        excerpt.innerHTML = data.excerpt;
        anchor.appendChild(excerpt);
      }
      anchor.addEventListener("click", function () {
        closeSearch();
      });
      item.appendChild(anchor);
      els.hits.appendChild(item);
    });
  }

  function renderPagination(totalPages) {
    els.pagination.innerHTML = "";
    if (totalPages <= 1) {
      return;
    }
    function addItem(label, page, options) {
      options = options || {};
      var item = document.createElement("span");
      item.className = "pagination-item";
      if (options.current) {
        item.classList.add("current");
      }
      if (options.disabled) {
        item.classList.add("disabled-item");
      }
      var inner;
      if (options.disabled) {
        inner = document.createElement("span");
      } else {
        inner = document.createElement("a");
        inner.href = "#";
        inner.setAttribute("role", "button");
        inner.addEventListener("click", function (event) {
          event.preventDefault();
          if (isOpen) {
            renderPage(page, searchToken);
          }
        });
      }
      inner.className = "page-number";
      inner.textContent = label;
      item.appendChild(inner);
      els.pagination.appendChild(item);
    }

    addItem("‹", currentPage - 1, { disabled: currentPage === 1 });
    var pages = [];
    var start = Math.max(1, currentPage - 2);
    var end = Math.min(totalPages, currentPage + 2);
    if (start > 1) {
      pages.push(1);
      if (start > 2) {
        pages.push("...");
      }
    }
    for (var i = start; i <= end; i++) {
      pages.push(i);
    }
    if (end < totalPages) {
      if (end < totalPages - 1) {
        pages.push("...");
      }
      pages.push(totalPages);
    }
    pages.forEach(function (page) {
      if (page === "...") {
        var item = document.createElement("span");
        item.className = "pagination-item";
        var inner = document.createElement("span");
        inner.className = "page-number";
        inner.textContent = "…";
        item.appendChild(inner);
        els.pagination.appendChild(item);
        return;
      }
      addItem(String(page), page, { current: page === currentPage });
    });
    addItem("›", currentPage + 1, { disabled: currentPage === totalPages });
  }

  function createSearchUI() {
    var subNav = document.getElementById("sub-nav");
    if (subNav && !document.getElementById("nav-search-btn")) {
      var trigger = document.createElement("a");
      trigger.id = "nav-search-btn";
      trigger.className = "nav-icon popup-trigger";
      trigger.setAttribute("role", "button");
      trigger.setAttribute("tabindex", "0");
      trigger.setAttribute("title", "搜索");
      trigger.setAttribute("aria-label", "搜索");
      var darkModeBtn = subNav.querySelector(".dark-mode-btn");
      if (darkModeBtn) {
        subNav.insertBefore(trigger, darkModeBtn);
      } else {
        subNav.appendChild(trigger);
      }
      trigger.addEventListener("click", function (event) {
        event.preventDefault();
        openSearch();
      });
      trigger.addEventListener("keydown", function (event) {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openSearch();
        }
      });
    }

    if (!document.querySelector(".site-search")) {
      var wrapper = document.createElement("div");
      wrapper.className = "site-search";
      wrapper.innerHTML =
        '<div class="reimu-popup popup" role="dialog" aria-modal="true" aria-label="搜索">' +
        '<div class="reimu-search">' +
        '<div class="reimu-search-input-icon"></div>' +
        '<div id="reimu-search-input">' +
        '<input type="search" placeholder="搜索文章..." aria-label="搜索文章" autocomplete="off" spellcheck="false">' +
        "</div>" +
        '<div class="popup-btn-close" role="button" tabindex="0" aria-label="关闭搜索" title="关闭"></div>' +
        "</div>" +
        '<div class="reimu-results">' +
        '<div id="reimu-stats"></div>' +
        '<div id="reimu-hits"></div>' +
        '<div id="reimu-pagination" class="reimu-pagination"></div>' +
        "</div>" +
        '<img class="reimu-bg" src="/images/reimu.png" alt="">' +
        "</div>";
      document.body.appendChild(wrapper);
    }

    var mask = document.getElementById("mask");
    if (!mask) {
      mask = document.createElement("div");
      mask.id = "mask";
      mask.className = "hide";
      document.body.appendChild(mask);
    }

    els.popup = document.querySelector(".site-search .popup");
    els.mask = mask;
    els.input = document.querySelector("#reimu-search-input input");
    els.hits = document.getElementById("reimu-hits");
    els.stats = document.getElementById("reimu-stats");
    els.pagination = document.getElementById("reimu-pagination");
    els.close = document.querySelector(".site-search .popup-btn-close");
    els.trigger = document.getElementById("nav-search-btn");

    els.input.addEventListener("input", onInput);
    els.close.addEventListener("click", closeSearch);
    els.close.addEventListener("keydown", function (event) {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        closeSearch();
      }
    });
    els.mask.addEventListener("click", closeSearch);
    document.addEventListener("keydown", onGlobalKeydown);
    setHint();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", createSearchUI);
  } else {
    createSearchUI();
  }
})();
