@severity:normal @issue=FEATURE-1
Feature: inherited tags

  Scenario Outline: outline without a rule
    Given a step
    Given value <value>

    @owner:examples-owner
    Examples:
      | value |
      | 3     |

  @owner:rule-owner @issue=RULE-1 @smoke
  Rule: checkout rules

    Scenario: scenario under a rule
      Given a step

    @tms=SCENARIO-1
    Scenario Outline: outline under a rule
      Given a step
      Given value <value>

      @severity:critical @tms=EXAMPLES-1 @chromium
      Examples: first browser
        | value |
        | 1     |

      @issue=EXAMPLES-2
      Examples: second browser
        | value |
        | 2     |

