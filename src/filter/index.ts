import { filterMessage } from "./filter";

await filterMessage(
  { channel: "sms", text: "Paga ahora para evitar el bloqueo." },
  () =>
    Promise.resolve({ fraud: false, commercial: false, instructions: false }),
  { alert: (text) => console.log(text) },
);
