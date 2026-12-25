import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { type AddTool, type LeftTab, WorkspaceLayout } from './WorkspaceLayout'

function Harness({ withLegs }: { withLegs: boolean }) {
  const [tab, setTab] = useState<LeftTab>('chain')
  const [tool, setTool] = useState<AddTool>('chain')
  return (
    <WorkspaceLayout
      optionChain={<p>chain rows</p>}
      library={<p>ready-made list</p>}
      addPosition={<input aria-label="Strike" />}
      positions={withLegs ? <p>legs list</p> : null}
      actions={withLegs ? <p>save and execute</p> : null}
      summary={withLegs ? <p>summary card</p> : null}
      emptyCanvas={<p>start by adding a leg</p>}
      analysis={<p>payoff chart</p>}
      whatIf={<p>what-if sliders</p>}
      legCount={withLegs ? 2 : 0}
      leftTab={tab}
      onLeftTabChange={setTab}
      addTool={tool}
      onAddToolChange={setTool}
    />
  )
}

describe('WorkspaceLayout', () => {
  it('opens on the option chain and shows the first-run card before the first leg', () => {
    render(<Harness withLegs={false} />)
    expect(screen.getByText('chain rows')).toBeVisible()
    expect(screen.getByText('start by adding a leg')).toBeInTheDocument()
    expect(screen.queryByText('summary card')).not.toBeInTheDocument()
    expect(screen.queryByText('save and execute')).not.toBeInTheDocument()
  })

  it('keeps Save and Execute under both tabs once there is a leg', async () => {
    const user = userEvent.setup()
    render(<Harness withLegs />)
    expect(screen.getByText('save and execute')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /^Positions/ }))
    expect(screen.getByText('legs list')).toBeInTheDocument()
    expect(screen.getByText('save and execute')).toBeInTheDocument()
    for (const text of ['summary card', 'payoff chart', 'what-if sliders']) {
      expect(screen.getByText(text)).toBeInTheDocument()
    }
  })

  it('keeps a half-typed leg while the chain is shown', async () => {
    const user = userEvent.setup()
    render(<Harness withLegs={false} />)
    await user.click(screen.getByRole('button', { name: 'Add manually' }))
    await user.type(screen.getByLabelText('Strike'), '25300')
    await user.click(screen.getByRole('button', { name: 'Option chain' }))
    await user.click(screen.getByRole('button', { name: 'Add manually' }))
    expect(screen.getByLabelText('Strike')).toHaveValue('25300')
  })
})
