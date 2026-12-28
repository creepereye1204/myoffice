// miniPaint는 저장 여부와 상관없이 그림이 있으면 나가기 확인창을 띄운다.
// 번들보다 먼저 실행해 miniPaint의 beforeunload 등록을 막고, image-editor.js가 저장 상태로 확인한다.
(() => {
  const add = window.addEventListener;
  window.addEventListener = function (type, listener, options) {
    if (type === 'beforeunload' && this === window && !window.rhwpLeaveGuard) return undefined;
    return add.call(this, type, listener, options);
  };
})();
