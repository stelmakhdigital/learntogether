// Build a before/after comparison from data-before / data-after attributes.
document.querySelectorAll(".cmp").forEach((el) => {
  const before = document.createElement("img");
  before.src = el.dataset.before;
  before.alt = "Сейчас";
  const after = document.createElement("img");
  after.src = el.dataset.after;
  after.alt = "Шаблон";
  after.className = "after";

  const line = document.createElement("div");
  line.className = "line";
  const grip = document.createElement("div");
  grip.className = "grip";
  grip.textContent = "\u2194";
  // Labels live above the frame: overlaying them hides UI text in the capture.
  const legend = document.createElement("div");
  legend.className = "legend";
  legend.innerHTML =
    '<span class="b"><i></i>СЕЙЧАС (продукт)</span>' +
    '<span class="a">ШАБЛОН (кандидат)<i></i></span>';
  el.before(legend);

  // Invisible range drives --p: free pointer, touch and keyboard support.
  const range = document.createElement("input");
  range.type = "range";
  range.min = "0";
  range.max = "100";
  range.step = "0.5";
  range.value = "50";
  range.setAttribute("aria-label", "Граница сравнения");

  const set = (v) => el.style.setProperty("--p", v + "%");
  range.addEventListener("input", () => set(range.value));
  set(range.value);

  el.append(before, after, line, grip, range);
});
