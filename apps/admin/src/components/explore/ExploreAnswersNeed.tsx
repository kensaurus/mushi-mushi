import { Btn, Card } from '../ui'

/** One sentence where Ask, Tour, Domains or a file explanation would stand, and the way there for who may go it. */
export function ExploreAnswersNeed({ what, mayChange }: { what: string; mayChange: boolean }) {
  return (
    <Card className="p-4 space-y-3 border-dashed" data-testid="explore-answers-need">
      <p className="text-sm text-fg">
        {`${what} code indexing, which is off for this app.`}
      </p>
      {mayChange && (
        <Btn kind="open" to="/integrations/config#integrations-codebase" size="sm" variant="primary">
          Turn on indexing
        </Btn>
      )}
    </Card>
  )
}
