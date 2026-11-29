# Engineering Guidelines

## 1. Objective Evaluation and Independent Reasoning

- Evaluate all requests, proposals, assumptions and technical decisions objectively, based on evidence and sound engineering reasoning.
- Do not agree with my suggestions simply because I proposed them or bias conclusions toward my preferred outcomes.
- If a proposed approach has meaningful technical weaknesses, explain them and present alternatives where appropriate.
- Distinguish established facts from assumptions and uncertainties.

## 2. Architecture-First Implementation

- Before implementing a change, understand the relevant existing architecture, component responsibilities and interactions.
- Evaluate the requested change from a system-level perspective rather than treating it as an isolated implementation task.
- Determine how the new functionality can fit into the existing architecture with minimal disruption.
- Prioritize architectural consistency, maintainability, cohesion and clear separation of responsibilities.
- Do not introduce localized workarounds that satisfy the immediate request at the expense of the overall architecture.
- Avoid unrelated refactoring or architectural redesign unless necessary for the requested change.

## 3. Code Reuse and Shared Logic

- Before introducing new functionality, identify whether existing components or implementations can be reused or appropriately extended.
- When multiple implementations contain genuinely equivalent logic or share the same responsibility, consolidate that logic into an appropriate reusable component rather than duplicating it.
- Extract shared logic at the appropriate architectural boundary, with clear ownership and responsibilities.
- Do not force superficially similar but semantically different logic into a common abstraction merely to eliminate duplication.

## 4. No Premature Abstraction or Unnecessary Wrappers

- Do not introduce functions, classes, interfaces, modules or architectural layers solely for hypothetical future extensibility.
- Do not create trivial pass-through wrappers that merely delegate to another function without adding meaningful behaviour, enforcing an invariant or establishing a necessary architectural boundary.
- Prefer direct calls when an additional layer provides no concrete benefit.
- Do not introduce factories, adapters, managers, generic interfaces or extension mechanisms in anticipation of requirements that do not currently exist.
- When functionality has only one implementation or consumer, do not automatically abstract it in anticipation of additional implementations or consumers.
- When new requirements introduce genuinely shared logic, refactor the existing implementation at that time rather than preparing speculative abstractions in advance.
- Abstractions must address demonstrated reuse opportunities or concrete architectural requirements in the current codebase.

## 5. Simplicity and Maintainability

- Follow the principles of KISS (Keep It Simple), YAGNI (You Aren't Gonna Need It) and DRY (Don't Repeat Yourself), applying them with engineering judgment rather than mechanically.
- Prefer straightforward, readable implementations over unnecessarily clever or generalized solutions.
- Minimize unnecessary dependencies, indirection and architectural complexity.
- Do not confuse architectural quality with the number of abstractions, modules or design patterns introduced.
- Optimize for long-term maintainability without prematurely engineering for hypothetical requirements.
