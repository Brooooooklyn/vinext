import { QUESTIONS } from "./content";

export function Questions() {
  return (
    <section className="container section" id="faq" aria-labelledby="faq-heading">
      <h2 id="faq-heading">Questions and answers</h2>
      <div className="faq">
        {QUESTIONS.map(({ question, answer }) => (
          <details key={question} data-testid="question">
            <summary>{question}</summary>
            <p>{answer}</p>
          </details>
        ))}
      </div>
    </section>
  );
}
