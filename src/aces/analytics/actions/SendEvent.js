export const config = {
  highlight: false,
  deprecated: false,
  isAsync: false,
  listName: "Send Event",
  displayText: "Send Analytics Event [i]{0}[/i], [i]{1}[/i], [i]{2}[/i]",
  description:
    "Send a game analytics event (Poki measure). Use start, complete or fail for progress, visible or interact for UI, or any custom action. Do not use / or ^.",
  params: [
    {
      id: "category",
      autocompleteId: "category",
      name: "Category",
      desc: "The broad group, e.g. level, tutorial, button, shop-item, rewarded",
      type: "string",
      initialValue: "",
    },
    {
      id: "action",
      autocompleteId: "action",
      name: "What",
      desc: "The specific thing measured, e.g. 1, tutorial, shop, treasure-chest",
      type: "string",
      initialValue: "",
    },
    {
      id: "label",
      autocompleteId: "label",
      name: "Action",
      desc: "start, complete or fail (progress), visible or interact (UI), or any custom value",
      type: "string",
      initialValue: "",
    },
  ],
};

export const expose = true;

export default function (category, what, action) {
  this._postToDOMAsync("AnalyticsEvent", { category, what, action });
}
