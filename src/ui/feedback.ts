export const feedback = `<details class="price-feedback">
  <summary>Need a lower price? Tell us what's fair.</summary>
  <form method="post" action="/api/price-feedback">
    <label>Fair price or note<textarea name="note" required rows="2" maxlength="1000" placeholder="What would work for your firm?"></textarea></label>
    <label>Email (optional)<input name="email" type="email" autocomplete="email" maxlength="254" pattern=".+@.+\\..+"></label>
    <button type="submit">Send feedback</button>
    <span role="status"></span>
  </form>
</details>`;

// Result cards can be inserted after the initial page load.
export const feedbackScript = `
document.addEventListener("submit", async event => {
  const form = event.target;
  if (!form.matches(".price-feedback form")) return;
  event.preventDefault();
  const button = form.querySelector("button");
  const status = form.querySelector("[role=status]");
  if (button.disabled) return;
  if (!form.elements.note.value.trim()) {
    status.textContent = "Enter a price or note.";
    form.elements.note.focus();
    return;
  }
  button.disabled = true;
  status.textContent = "Sending…";
  try {
    const response = await fetch("/api/price-feedback", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify(Object.fromEntries(new FormData(form)))
    });
    if (!response.ok) throw new Error();
    form.reset();
    status.textContent = "Thanks for your feedback.";
  } catch {
    status.textContent = "Couldn’t send feedback. Check your details and try again.";
  } finally {
    button.disabled = false;
  }
});`;
